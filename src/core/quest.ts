// Button-run quest (Phase 14+), shared by both renderers. The player presses a
// freely-chosen first switch to begin, then a per-attempt RANDOM chain over the
// remaining switches (each within a per-leg time budget), then races to the exit
// door. Randomized order forces the player to learn the path between every pair
// of switches — the point of a non-Euclidean maze you can't spatially memorize.
//
// This module is renderer-agnostic: it owns the state machine + the timer's
// distance estimate. Renderers feed it events (pressSwitch / tryExit / tick) and
// read its state to draw the HUD and the switch/exit tile states.

import type { Maze } from './mazeGraph';
import { openDoorwaysFor, partnerOf, roomById } from './mazeGraph';
import type { DoorwayDef } from './doorway';
import type { RoomTemplate } from './roomTemplate';
import type { ColorIndex } from './spray';

// Special-room conventions (see CLAUDE.md "Button-run quest").
export const SWITCH_TEMPLATE_IDS = ['switch-room', 'switch-room-2'];
export const EXIT_TEMPLATE_ID = 'exit-room';
export const SWITCH_TILE = 493;       // untoggled switch glyph (recolored per switch color)
export const SWITCH_TILE_ON = 494;    // toggled switch glyph
export const EXIT_TILE_LOCKED = 552;  // locked exit door
export const EXIT_TILE_OPEN = 551;    // unlocked exit door

export interface SwitchInfo {
  roomId: number;
  color: ColorIndex;
}

export interface QuestConfig {
  maze: Maze;
  switches: SwitchInfo[];
  exitRoomId: number;
  walkSpeed: number; // world units / sec (tiles for 2D, meters for 3D)
  margin: number;    // per-leg budget multiplier (slack)
  rng?: () => number;
}

export type QuestPhase = 'idle' | 'running' | 'won';

// Find the first cell painted with `tileId` in a template (the interactive
// cell). Returns null if absent.
export function findTileCell(
  room: RoomTemplate,
  tileId: number,
): { cx: number; cy: number } | null {
  for (let y = 0; y < room.tiles.length; y++) {
    const r = room.tiles[y]!;
    for (let x = 0; x < r.length; x++) {
      if (r[x] === tileId) return { cx: x, cy: y };
    }
  }
  return null;
}

function shuffle<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
}

// Midpoint of a doorway's opening in template-local tile coords.
function doorwayMidpoint(d: DoorwayDef, room: RoomTemplate): { x: number; y: number } {
  const c = d.position + d.width / 2;
  switch (d.side) {
    case 'N': return { x: c, y: 0 };
    case 'S': return { x: c, y: room.height };
    case 'W': return { x: 0, y: c };
    case 'E': return { x: room.width, y: c };
  }
}

// Build the routing graph used for timer budgets: one node per room CENTER and
// one per OPEN doorway. Within a room, center↔doorway weighs the straight-line
// distance; a crossed doorway seam weighs 0. A leg's distance is then the
// Dijkstra shortest path between two room-center nodes — i.e.
// startCenter → doorway → (0) → doorway → center → … → endCenter.
type Adjacency = Map<string, Array<[string, number]>>;

const centerKey = (roomId: number): string => `c${roomId}`;
const doorKey = (roomId: number, doorwayId: string): string => `d${roomId}|${doorwayId}`;

function buildDistanceGraph(maze: Maze): Adjacency {
  const adj: Adjacency = new Map();
  const add = (a: string, b: string, w: number): void => {
    let list = adj.get(a);
    if (!list) { list = []; adj.set(a, list); }
    list.push([b, w]);
  };
  for (const r of maze.rooms) {
    const t = r.template;
    const cx = t.width / 2, cy = t.height / 2;
    const cKey = centerKey(r.id);
    for (const d of openDoorwaysFor(maze, r.id)) {
      const mid = doorwayMidpoint(d, t);
      const w = Math.hypot(cx - mid.x, cy - mid.y);
      const dKey = doorKey(r.id, d.id);
      add(cKey, dKey, w);
      add(dKey, cKey, w);
      const partner = partnerOf(maze, r.id, d.id);
      // Seam between paired doorways has zero length. Added from both ends as we
      // visit each room, which is harmless (Dijkstra ignores the duplicate).
      if (partner) add(dKey, doorKey(partner.roomId, partner.doorwayId), 0);
    }
  }
  return adj;
}

function dijkstra(adj: Adjacency, from: string, to: string): number {
  const dist = new Map<string, number>();
  dist.set(from, 0);
  // Small graphs (≤ a few dozen rooms) — a linear-scan frontier is plenty.
  const visited = new Set<string>();
  while (true) {
    let best: string | null = null;
    let bestD = Infinity;
    for (const [k, d] of dist) {
      if (!visited.has(k) && d < bestD) { bestD = d; best = k; }
    }
    if (best === null) break;
    if (best === to) return bestD;
    visited.add(best);
    for (const [nb, w] of adj.get(best) ?? []) {
      if (visited.has(nb)) continue;
      const nd = bestD + w;
      if (nd < (dist.get(nb) ?? Infinity)) dist.set(nb, nd);
    }
  }
  return dist.get(to) ?? Infinity;
}

export class Quest {
  private cfg: QuestConfig;
  private rng: () => number;
  private adj: Adjacency;

  phase: QuestPhase = 'idle';
  // The randomly-drawn order over the switches NOT chosen as the start, plus a
  // cursor. The current switch target is order[legIndex].
  private order: number[] = [];
  private legIndex = 0;
  private pressed = new Set<number>();
  private lastRoomId = -1; // room the player most recently pressed/started from

  // Public, read by the HUD.
  targetRoomId: number | null = null;
  targetIsExit = false;
  targetColor: ColorIndex | null = null;
  timeLeft = 0;
  legBudget = 0;

  constructor(cfg: QuestConfig) {
    this.cfg = cfg;
    this.rng = cfg.rng ?? Math.random;
    this.adj = buildDistanceGraph(cfg.maze);
  }

  get switchCount(): number {
    return this.cfg.switches.length;
  }

  isSwitchPressed(roomId: number): boolean {
    return this.pressed.has(roomId);
  }

  isExitUnlocked(): boolean {
    return this.phase !== 'idle' && this.pressed.size === this.cfg.switches.length;
  }

  private colorOf(roomId: number): ColorIndex | null {
    return this.cfg.switches.find((s) => s.roomId === roomId)?.color ?? null;
  }

  // Budget for walking from one room's center to another, in seconds, scaled by
  // the difficulty margin. Falls back to a generous value if disconnected.
  private legSeconds(fromRoomId: number, toRoomId: number): number {
    const d = dijkstra(this.adj, centerKey(fromRoomId), centerKey(toRoomId));
    const dist = Number.isFinite(d) ? d : 50;
    return (dist / this.cfg.walkSpeed) * this.cfg.margin;
  }

  // Point the current target at the switch order[legIndex], or the exit if the
  // chain is exhausted, and (re)start the leg timer from `fromRoomId`.
  private aimNext(fromRoomId: number): void {
    if (this.legIndex < this.order.length) {
      const next = this.order[this.legIndex]!;
      this.targetRoomId = next;
      this.targetIsExit = false;
      this.targetColor = this.colorOf(next);
      this.legBudget = this.legSeconds(fromRoomId, next);
    } else {
      this.targetRoomId = this.cfg.exitRoomId;
      this.targetIsExit = true;
      this.targetColor = null;
      this.legBudget = this.legSeconds(fromRoomId, this.cfg.exitRoomId);
    }
    this.timeLeft = this.legBudget;
  }

  // Player stepped onto a switch's cell. Idle → begin (this is the free start).
  // Running → advances only if it's the current target; any other switch is a
  // no-op. Returns true if it advanced state (for an optional SFX/flash hook).
  pressSwitch(roomId: number): boolean {
    if (this.phase === 'won') return false;
    const isSwitch = this.cfg.switches.some((s) => s.roomId === roomId);
    if (!isSwitch) return false;

    if (this.phase === 'idle') {
      this.pressed = new Set([roomId]);
      this.order = this.cfg.switches
        .filter((s) => s.roomId !== roomId)
        .map((s) => s.roomId);
      shuffle(this.order, this.rng);
      this.legIndex = 0;
      this.lastRoomId = roomId;
      this.phase = 'running';
      this.aimNext(roomId);
      return true;
    }

    // running
    if (this.targetIsExit) return false; // chain done — must reach the exit now.
    if (roomId !== this.targetRoomId) return false; // wrong switch: no-op.

    this.pressed.add(roomId);
    this.lastRoomId = roomId;
    this.legIndex++;
    this.aimNext(roomId);
    return true;
  }

  // Player stepped onto the exit cell. Wins only if the door is unlocked.
  tryExit(roomId: number): boolean {
    if (this.phase !== 'running') return false;
    if (!this.targetIsExit || roomId !== this.cfg.exitRoomId) return false;
    this.phase = 'won';
    this.targetRoomId = null;
    this.timeLeft = 0;
    return true;
  }

  // Advance the leg timer. Returns 'fail' the frame the timer expires.
  tick(dt: number): 'fail' | null {
    if (this.phase !== 'running') return null;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.fail();
      return 'fail';
    }
    return null;
  }

  // Timeout → back to idle: all switches reset, exit relocks, chain forgotten.
  // The maze layout (and any spray marks) are untouched; the player re-starts by
  // pressing any switch, which draws a fresh random chain.
  private fail(): void {
    this.phase = 'idle';
    this.pressed.clear();
    this.order = [];
    this.legIndex = 0;
    this.targetRoomId = null;
    this.targetIsExit = false;
    this.targetColor = null;
    this.timeLeft = 0;
    this.legBudget = 0;
    this.lastRoomId = -1;
  }
}
