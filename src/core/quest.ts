// Button-run quest (Phase 14+), shared by both renderers. The player presses a
// freely-chosen first switch to begin, then a per-attempt RANDOM chain over the
// remaining switches (each within a per-leg time budget), then races to the exit
// door. Randomized order forces the player to learn the path between every pair
// of switches — the point of a non-Euclidean maze you can't spatially memorize.
//
// This module is renderer-agnostic: it owns the state machine + the timer's
// distance estimate, and talks to the maze only through the small structural
// `QuestMazeView` below. The 2D and 3D renderers each adapt their own maze type
// (and their own way of marking the interactive cell) — the core imports
// neither `Maze` nor `Maze3D`.

import type { DoorwayDef } from './doorway';
import type { ColorIndex } from './spray';

// Minimal view of a maze the quest needs: room dimensions + doorways for the
// distance graph, and the connectivity lookups. Both renderers' maze types
// satisfy this with a one-line adapter.
export interface QuestRoomView {
  id: number;
  width: number;   // template units (tiles in 2D, cells in 3D)
  height: number;
  doorways: readonly DoorwayDef[];
}
export interface QuestMazeView {
  rooms: readonly QuestRoomView[];
  openDoorways(roomId: number): readonly DoorwayDef[];
  partner(roomId: number, doorwayId: string): { roomId: number; doorwayId: string } | null;
}

export interface SwitchInfo {
  roomId: number;
  color: ColorIndex;
}

export interface QuestConfig {
  maze: QuestMazeView;
  switches: SwitchInfo[];
  exitRoomId: number;
  // World units / sec, in the SAME units as room width/height (tiles/s for 2D,
  // cells/s for 3D — i.e. m/s ÷ 4). Keeps the distance graph honest.
  walkSpeed: number;
  margin: number;    // per-leg budget multiplier (slack)
  rng?: () => number;
}

export type QuestPhase = 'idle' | 'running' | 'won';

function shuffle<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
}

// Midpoint of a doorway's opening in template-local coords.
function doorwayMidpoint(d: DoorwayDef, room: QuestRoomView): { x: number; y: number } {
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

function buildDistanceGraph(view: QuestMazeView): Adjacency {
  const adj: Adjacency = new Map();
  const add = (a: string, b: string, w: number): void => {
    let list = adj.get(a);
    if (!list) { list = []; adj.set(a, list); }
    list.push([b, w]);
  };
  for (const r of view.rooms) {
    const cx = r.width / 2, cy = r.height / 2;
    const cKey = centerKey(r.id);
    for (const d of view.openDoorways(r.id)) {
      const mid = doorwayMidpoint(d, r);
      const w = Math.hypot(cx - mid.x, cy - mid.y);
      const dKey = doorKey(r.id, d.id);
      add(cKey, dKey, w);
      add(dKey, cKey, w);
      const partner = view.partner(r.id, d.id);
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

  // Player reached a switch's marker. Idle → begin (this is the free start).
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

  // Player reached the exit marker. Wins only if the door is unlocked.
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
