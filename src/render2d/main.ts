import { TILESET_URL, TILESET_TRANSPARENT_URL, TILE_SIZE, tilePixelOffset } from '../core/tileset';
import { loadRoom, loadRoomList } from '../core/roomLoader';
import {
  makePlayer, movePlayer, pickSpawn, stepMazePlayer,
  type Player, type MazePlayer,
} from '../core/player';
import type { RoomTemplate } from '../core/roomTemplate';
import type { DoorwayDef, DoorSide } from '../core/doorway';
import type { Maze } from '../core/mazeGraph';
import { roomById, openDoorwaysFor, isDoorwayOpen, partnerOf, doorwayOnRoom } from '../core/mazeGraph';
import { generateMaze, type SpecialRooms } from '../core/generator';
import { SprayLayer, SPRAY_COLORS, SPRAY_COLOR_COUNT, parseCellKey, type ColorIndex } from '../core/spray';
import { Quest, type SwitchInfo, type QuestMazeView } from '../core/quest';

// 2D special-room conventions: the generator force-includes these templates and
// tags the interactive cell by tile id (the quest core stays unit/tile-agnostic).
const SWITCH_TEMPLATE_IDS = ['switch-room', 'switch-room-2'];
const EXIT_TEMPLATE_ID = 'exit-room';
const SWITCH_TILE = 493;       // untoggled switch glyph (recolored per switch color)
const SWITCH_TILE_ON = 494;    // toggled switch glyph
const EXIT_TILE_LOCKED = 552;  // locked exit door
const EXIT_TILE_OPEN = 551;    // unlocked exit door

// First cell painted with `tileId` (the interactive cell), or null.
function findTileCell(room: RoomTemplate, tileId: number): { cx: number; cy: number } | null {
  for (let y = 0; y < room.tiles.length; y++) {
    const r = room.tiles[y]!;
    for (let x = 0; x < r.length; x++) if (r[x] === tileId) return { cx: x, cy: y };
  }
  return null;
}

const PIXELS_PER_TILE = 40;
const PLAYER_SPRITE_ID = 318;       // Kenney 1-bit pack (transparent variant).
const SPRAY_SPRITE_ID = 618;        // White spray mark (transparent variant); tinted per color.
const BLOCKED_DOOR_SPRITE_ID = 550; // Locked-door sprite drawn over blocked doorways.
const PLAYER_SPRITE_SIZE = 1.1;     // tile units; slightly larger than collision circle.
const PORTAL_MAX_DEPTH = 6;         // how many rooms past the current one to render through portals.
const FRUSTUM_FAR = 80;             // length (tiles) of the visible-cone rays past the doorway corners.
const FRUSTUM_APEX_EPS = 0.05;      // push apex this far inside the room from the doorway plane to keep the cone non-degenerate.
const LOS_SAMPLES_PER_DOORWAY = 5;  // sample points along each doorway when testing LOS for recursion pruning.

type Mode = { kind: 'single'; room: RoomTemplate } | { kind: 'maze'; maze: Maze };

interface DebugRect {
  originX: number; originY: number; W: number; H: number; depth: number; roomId: number;
}
interface DebugSample {
  x: number; y: number; visible: boolean; depth: number;
}
interface DebugFrustum {
  ax: number; ay: number; bx: number; by: number; cx: number; cy: number; depth: number;
}
interface DebugInfo {
  rooms: DebugRect[];
  samples: DebugSample[];
  frustums: DebugFrustum[];
}

interface State {
  mode: Mode | null;
  player: MazePlayer;
  tileset: HTMLImageElement;            // colored_packed.png — opaque-background tiles for rooms.
  tilesetTransparent: HTMLImageElement; // colored-transparent_packed.png — for sprites/overlays.
  keys: Set<string>;
  lastTime: number;
  debug: boolean;
  debugInfo: DebugInfo;
  spray: SprayLayer;
  activeColor: ColorIndex;
  sprayTints: HTMLCanvasElement[];      // #618 pre-tinted to each SPRAY_COLORS entry.
  quest: Quest | null;                  // button-run quest (maze mode w/ switches).
  switchTintsOff: HTMLCanvasElement[];  // #493 tinted per color (untoggled switch).
  switchTintsOn: HTMLCanvasElement[];   // #494 tinted per color (toggled switch).
  lastInteract: string | null;          // "roomId:cx,cy" the player currently stands on (edge-trigger).
}

// Quest difficulty, taken from URL params (homepage links set them). Captured at
// boot so the Regenerate button reuses the same settings.
interface QuestParams {
  switchCount: number;
  margin: number;
  forceRedraw: boolean;
}
const questParams: QuestParams = { switchCount: 0, margin: 1.5, forceRedraw: false };

const state: State = {
  mode: null,
  player: { ...makePlayer(0, 0), currentRoomId: 0 },
  tileset: new Image(),
  tilesetTransparent: new Image(),
  keys: new Set(),
  lastTime: performance.now(),
  debug: false,
  debugInfo: { rooms: [], samples: [], frustums: [] },
  spray: new SprayLayer(),
  activeColor: 0,
  sprayTints: [],
  quest: null,
  switchTintsOff: [],
  switchTintsOn: [],
  lastInteract: null,
};

// Pre-render a transparent-sheet glyph tinted to each palette color, once at
// load. `source-in` keeps the glyph's alpha shape but replaces its color. Used
// for the spray sprite (#618) and the per-color switch glyphs (#493/#494).
function buildTileTints(sheet: HTMLImageElement, tileId: number): HTMLCanvasElement[] {
  const { x: sx, y: sy } = tilePixelOffset(tileId);
  return SPRAY_COLORS.map((color) => {
    const c = document.createElement('canvas');
    c.width = TILE_SIZE;
    c.height = TILE_SIZE;
    const cx = c.getContext('2d')!;
    cx.imageSmoothingEnabled = false;
    cx.drawImage(sheet, sx, sy, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    cx.globalCompositeOperation = 'source-in';
    cx.fillStyle = color;
    cx.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
    return c;
  });
}

function setActiveColor(c: ColorIndex): void {
  state.activeColor = c;
  const sw = document.getElementById('spray-swatch');
  if (sw) sw.style.background = SPRAY_COLORS[c];
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image ${url}`));
    img.src = url;
  });
}

function setStatus(msg: string): void {
  const el = document.getElementById('status');
  if (el) el.textContent = msg;
}

function currentRoom(): RoomTemplate | null {
  if (!state.mode) return null;
  if (state.mode.kind === 'single') return state.mode.room;
  return roomById(state.mode.maze, state.player.currentRoomId)?.template ?? null;
}

function updateRoomInfo(): void {
  const el = document.getElementById('room-info');
  if (!el || !state.mode) return;
  if (state.mode.kind === 'single') {
    const r = state.mode.room;
    el.innerHTML = `<b>single:</b> ${r.id} · ${r.width}×${r.height}`;
  } else {
    const maze = state.mode.maze;
    const inst = roomById(maze, state.player.currentRoomId);
    const tmpl = inst?.template;
    el.innerHTML = `<b>maze:</b> ${maze.rooms.length} rooms · ${maze.connections.length} connections · in <b>${tmpl?.id ?? '?'}</b> #${state.player.currentRoomId}`;
  }
}

// Refresh the quest HUD (target + countdown bar). Hidden when there is no quest
// or the player has won (the win overlay takes over).
function updateQuestHud(): void {
  const panel = document.getElementById('quest');
  const msg = document.getElementById('quest-msg');
  const bar = document.getElementById('quest-bar');
  const timer = document.getElementById('quest-timer');
  if (!panel || !msg || !bar || !timer) return;

  const q = state.quest;
  if (!q || q.phase === 'won') { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');

  if (q.phase === 'idle') {
    msg.innerHTML = `Press any switch to begin — find all <b>${q.switchCount}</b>`;
    timer.style.visibility = 'hidden';
    return;
  }

  timer.style.visibility = 'visible';
  const secs = `<span class="qsecs">${q.timeLeft.toFixed(1)}s</span>`;
  if (q.targetIsExit) {
    msg.innerHTML = `Reach the <b>EXIT</b> door! ${secs}`;
  } else if (q.targetColor !== null) {
    const sw = `<span class="qswatch" style="background:${SPRAY_COLORS[q.targetColor]}"></span>`;
    msg.innerHTML = `Next switch: ${sw} ${secs}`;
  }
  const frac = q.legBudget > 0 ? Math.max(0, Math.min(1, q.timeLeft / q.legBudget)) : 0;
  bar.style.width = `${(frac * 100).toFixed(1)}%`;
  bar.style.background = frac > 0.33 ? '#40e060' : '#ff4040';
}

function showWin(): void {
  document.getElementById('win-overlay')?.classList.remove('hidden');
}
function hideWin(): void {
  document.getElementById('win-overlay')?.classList.add('hidden');
}

async function loadSingleRoom(id: string): Promise<void> {
  const room = await loadRoom(id);
  state.mode = { kind: 'single', room };
  const spawn = pickSpawn(room);
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.currentRoomId = 0;
  setStatus(`Loaded ${id} (${room.width}×${room.height})`);
  updateRoomInfo();
}

async function loadMaze(roomCount: number): Promise<void> {
  const ids = await loadRoomList();
  // Separate the normal pool from the quest's special templates: switch rooms
  // and the exit room are force-included by the generator, never drawn as filler.
  const pool: RoomTemplate[] = [];
  const switchTemplates: RoomTemplate[] = [];
  let exitTemplate: RoomTemplate | null = null;
  for (const id of ids) {
    const room = await loadRoom(id);
    if (SWITCH_TEMPLATE_IDS.includes(id)) switchTemplates.push(room);
    else if (id === EXIT_TEMPLATE_ID) exitTemplate = room;
    else pool.push(room);
  }
  if (pool.length === 0) {
    setStatus('No rooms in /rooms — author some first.');
    return;
  }

  // Enable the quest only if asked (s>0) and the special templates exist.
  const wantQuest = questParams.switchCount > 0 && switchTemplates.length > 0 && exitTemplate;
  const special: SpecialRooms | undefined = wantQuest
    ? { switchTemplates, switchCount: questParams.switchCount, exitTemplate: exitTemplate! }
    : undefined;

  const { maze, attempts, twoOptSwaps } = generateMaze({
    pool,
    roomCount,
    special,
    forceRedraw: questParams.forceRedraw,
    maxRetries: 30,
  });
  state.spray.clear(); // new maze → drop old instance marks.
  state.lastInteract = null;
  hideWin();

  // Build the quest from the tagged instances.
  if (special) {
    const switches: SwitchInfo[] = maze.rooms
      .filter((r) => r.role === 'switch')
      .map((r) => ({ roomId: r.id, color: (r.switchColor ?? 0) as ColorIndex }));
    const exit = maze.rooms.find((r) => r.role === 'exit');
    const view: QuestMazeView = {
      rooms: maze.rooms.map((r) => ({
        id: r.id, width: r.template.width, height: r.template.height, doorways: r.template.doorways,
      })),
      openDoorways: (id) => openDoorwaysFor(maze, id),
      partner: (id, did) => partnerOf(maze, id, did),
    };
    state.quest = exit && switches.length
      ? new Quest({
          maze: view, switches, exitRoomId: exit.id,
          walkSpeed: state.player.speed, margin: questParams.margin,
        })
      : null;
  } else {
    state.quest = null;
  }

  const startInst = roomById(maze, maze.startRoomId)!;
  const spawn = pickSpawn(startInst.template);
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.currentRoomId = maze.startRoomId;
  state.mode = { kind: 'maze', maze };
  setStatus(`Generated ${maze.rooms.length} rooms · ${maze.connections.length} connections (attempts ${attempts}, 2-opt ${twoOptSwaps})`);
  updateRoomInfo();
  updateQuestHud();
}

function resizeCanvas(canvas: HTMLCanvasElement): void {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.floor(rect.width * dpr);
  canvas.height = Math.floor(rect.height * dpr);
}

// World-space placement of `partner` such that its `partnerDoor` aligns with
// `door` on the current room positioned at (originX, originY).
function placeOffset(
  current: RoomTemplate,
  door: DoorwayDef,
  partner: RoomTemplate,
  partnerDoor: DoorwayDef,
): { tx: number; ty: number } {
  switch (door.side) {
    case 'N': return { tx: door.position - partnerDoor.position, ty: -partner.height };
    case 'S': return { tx: door.position - partnerDoor.position, ty: current.height };
    case 'W': return { tx: -partner.width, ty: door.position - partnerDoor.position };
    case 'E': return { tx: current.width, ty: door.position - partnerDoor.position };
  }
}

function doorwayCorners(
  door: DoorwayDef,
  room: RoomTemplate,
  originX: number,
  originY: number,
): [{ x: number; y: number }, { x: number; y: number }] {
  switch (door.side) {
    case 'N': return [
      { x: originX + door.position,            y: originY },
      { x: originX + door.position + door.width, y: originY },
    ];
    case 'S': return [
      { x: originX + door.position,            y: originY + room.height },
      { x: originX + door.position + door.width, y: originY + room.height },
    ];
    case 'W': return [
      { x: originX, y: originY + door.position },
      { x: originX, y: originY + door.position + door.width },
    ];
    case 'E': return [
      { x: originX + room.width, y: originY + door.position },
      { x: originX + room.width, y: originY + door.position + door.width },
    ];
  }
}

// Build a triangular frustum from the player through the doorway corners. We
// normalise the (corner - apex) directions and extend each by a fixed distance
// so the cone is angularly correct (not scaled by how close the apex sits to a
// corner). The apex is pushed slightly inside the current room when the
// player is on or past the doorway plane, which otherwise produces a
// degenerate (zero-area) triangle.
function buildFrustum(
  door: DoorwayDef,
  room: RoomTemplate,
  originX: number, originY: number,
  px: number, py: number,
  ca: { x: number; y: number },
  cb: { x: number; y: number },
): Path2D {
  let apx = px, apy = py;
  switch (door.side) {
    case 'N': apy = Math.max(apy, originY + FRUSTUM_APEX_EPS); break;
    case 'S': apy = Math.min(apy, originY + room.height - FRUSTUM_APEX_EPS); break;
    case 'W': apx = Math.max(apx, originX + FRUSTUM_APEX_EPS); break;
    case 'E': apx = Math.min(apx, originX + room.width - FRUSTUM_APEX_EPS); break;
  }
  const dax = ca.x - apx, day = ca.y - apy;
  const dbx = cb.x - apx, dby = cb.y - apy;
  const lena = Math.hypot(dax, day) || 1;
  const lenb = Math.hypot(dbx, dby) || 1;
  const fax = apx + (dax / lena) * FRUSTUM_FAR;
  const fay = apy + (day / lena) * FRUSTUM_FAR;
  const fbx = apx + (dbx / lenb) * FRUSTUM_FAR;
  const fby = apy + (dby / lenb) * FRUSTUM_FAR;
  const path = new Path2D();
  path.moveTo(apx, apy);
  path.lineTo(fax, fay);
  path.lineTo(fbx, fby);
  path.closePath();
  return path;
}

// A doorway segment in world coordinates — used to assemble the chain of
// portals a recursion path has crossed.
interface ChainSeg { ax: number; ay: number; bx: number; by: number; }

// Standard 2D segment-segment intersection. Returns true iff the two open
// segments cross (endpoints touching counts as crossing).
function segmentsIntersect(
  px: number, py: number, sx: number, sy: number,
  ax: number, ay: number, bx: number, by: number,
): boolean {
  const d1x = sx - px, d1y = sy - py;
  const d2x = bx - ax, d2y = by - ay;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return false; // parallel
  const t1 = ((ax - px) * d2y - (ay - py) * d2x) / denom;
  const t2 = ((ax - px) * d1y - (ay - py) * d1x) / denom;
  return t1 >= 0 && t1 <= 1 && t2 >= 0 && t2 <= 1;
}

// LOS-pruning visibility test. A candidate doorway at depth N is visible iff
// the straight line from the player (world coords) to any sample on it
// (world coords) crosses EVERY doorway segment in the chain we recursed
// through. The chain has one entry per portal we've crossed (length N at
// depth N); an empty chain at depth 0 means the player is inside the
// rendered room and every open doorway is trivially visible.
//
// Non-walkable interior tiles (pillars, candles, pits) DO NOT block LOS —
// only the room's outer walls (which are exactly the doorway segments we
// require to be crossed) matter. If we ever want some interior cells to
// occlude as well, we'll add a separate `transparent` per cell rather than
// overloading walkability.
function isDoorwayVisible(
  room: RoomTemplate,
  door: DoorwayDef,
  originX: number, originY: number,
  px: number, py: number,
  chain: readonly ChainSeg[],
  // Debug-only side-channel; pass an array to collect sample results.
  collect?: { x: number; y: number; visible: boolean }[],
): boolean {
  if (chain.length === 0) return true;
  const INSIDE = 0.5;
  let anyVisible = false;
  for (let i = 0; i < LOS_SAMPLES_PER_DOORWAY; i++) {
    const t = (i + 0.5) / LOS_SAMPLES_PER_DOORWAY;
    let sxL = 0, syL = 0;
    switch (door.side) {
      case 'N': sxL = door.position + t * door.width; syL = INSIDE; break;
      case 'S': sxL = door.position + t * door.width; syL = room.height - INSIDE; break;
      case 'W': sxL = INSIDE; syL = door.position + t * door.width; break;
      case 'E': sxL = room.width - INSIDE; syL = door.position + t * door.width; break;
    }
    const sxw = originX + sxL;
    const syw = originY + syL;
    let visible = true;
    for (const c of chain) {
      if (!segmentsIntersect(px, py, sxw, syw, c.ax, c.ay, c.bx, c.by)) {
        visible = false;
        break;
      }
    }
    if (collect) collect.push({ x: sxL, y: syL, visible });
    if (visible) anyVisible = true;
  }
  return anyVisible;
}

// Quest state for a room being drawn: a switch (recolored to `color`, toggled
// when `on`) or the exit door (open when `on`).
interface RoomSpecial { role: 'switch' | 'exit'; color: ColorIndex; on: boolean }

function drawRoomAt(
  ctx: CanvasRenderingContext2D,
  room: RoomTemplate,
  openDoors: DoorwayDef[],
  blockedDoors: DoorwayDef[],
  originX: number,
  originY: number,
  marks?: ReadonlyMap<string, ColorIndex>,
  special?: RoomSpecial,
): void {
  // Default floor.
  ctx.fillStyle = '#2c2f38';
  ctx.fillRect(originX, originY, room.width, room.height);

  // Painted tiles.
  const tileset = state.tileset;
  if (tileset.complete && tileset.naturalWidth > 0) {
    ctx.imageSmoothingEnabled = false;
    for (let y = 0; y < room.height; y++) {
      const row = room.tiles[y]!;
      for (let x = 0; x < room.width; x++) {
        let t = row[x];
        if (t === null || t === undefined) continue;
        // Switch glyph is drawn separately (recolored) below — skip it here.
        if (special?.role === 'switch' && (t === SWITCH_TILE || t === SWITCH_TILE_ON)) continue;
        // Exit door swaps locked/open by quest state.
        if (special?.role === 'exit' && t === EXIT_TILE_LOCKED) t = special.on ? EXIT_TILE_OPEN : EXIT_TILE_LOCKED;
        const { x: sx, y: sy } = tilePixelOffset(t);
        ctx.drawImage(tileset, sx, sy, TILE_SIZE, TILE_SIZE, originX + x, originY + y, 1, 1);
      }
    }
  }

  // Spray marks on the floor (under walls / door sprites). Drawn in room-local
  // space, so they follow portal + loop transforms for free.
  if (marks && state.sprayTints.length) {
    ctx.imageSmoothingEnabled = false;
    for (const [key, color] of marks) {
      const { cx, cy } = parseCellKey(key);
      ctx.drawImage(state.sprayTints[color]!, originX + cx, originY + cy, 1, 1);
    }
  }

  // Recolored switch glyph on top of the floor/marks so it stays legible.
  if (special?.role === 'switch') {
    const cell = findTileCell(room, SWITCH_TILE);
    const tints = special.on ? state.switchTintsOn : state.switchTintsOff;
    if (cell && tints.length) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tints[special.color]!, originX + cell.cx, originY + cell.cy, 1, 1);
    }
  }

  // Locked-door sprite on top of any blocked doorway's interior cell.
  const tt = state.tilesetTransparent;
  if (tt.complete && tt.naturalWidth > 0) {
    const { x: sx, y: sy } = tilePixelOffset(BLOCKED_DOOR_SPRITE_ID);
    for (const d of blockedDoors) {
      const ix = d.side === 'W' ? 0 : d.side === 'E' ? room.width - 1 : d.position;
      const iy = d.side === 'N' ? 0 : d.side === 'S' ? room.height - 1 : d.position;
      // For doorway width > 1, place one sprite per covered cell.
      for (let i = 0; i < d.width; i++) {
        const cx = d.side === 'N' || d.side === 'S' ? ix + i : ix;
        const cy = d.side === 'W' || d.side === 'E' ? iy + i : iy;
        ctx.drawImage(tt, sx, sy, TILE_SIZE, TILE_SIZE, originX + cx, originY + cy, 1, 1);
      }
    }
  }

  // Perimeter walls with open doorway gaps.
  drawPerimeter(ctx, room, openDoors, originX, originY);
}

function drawPerimeter(
  ctx: CanvasRenderingContext2D,
  room: RoomTemplate,
  open: DoorwayDef[],
  originX: number,
  originY: number,
): void {
  const cuts: Record<'N' | 'S' | 'E' | 'W', [number, number][]> = { N: [], S: [], E: [], W: [] };
  for (const d of open) cuts[d.side].push([d.position, d.position + d.width]);

  ctx.strokeStyle = '#1a1d23';
  ctx.lineWidth = 0.12;

  const drawWith = (
    side: 'N' | 'S' | 'E' | 'W',
    full: [number, number],
    line: (a: number, b: number) => void,
  ): void => {
    const sorted = [...cuts[side]].sort((a, b) => a[0] - b[0]);
    let cursor = full[0];
    for (const [a, b] of sorted) {
      if (a > cursor) line(cursor, a);
      cursor = Math.max(cursor, b);
    }
    if (cursor < full[1]) line(cursor, full[1]);
  };

  drawWith('N', [0, room.width],  (a, b) => { ctx.beginPath(); ctx.moveTo(originX + a, originY);                ctx.lineTo(originX + b, originY);                ctx.stroke(); });
  drawWith('S', [0, room.width],  (a, b) => { ctx.beginPath(); ctx.moveTo(originX + a, originY + room.height);  ctx.lineTo(originX + b, originY + room.height);  ctx.stroke(); });
  drawWith('W', [0, room.height], (a, b) => { ctx.beginPath(); ctx.moveTo(originX,                originY + a); ctx.lineTo(originX,                originY + b); ctx.stroke(); });
  drawWith('E', [0, room.height], (a, b) => { ctx.beginPath(); ctx.moveTo(originX + room.width,   originY + a); ctx.lineTo(originX + room.width,   originY + b); ctx.stroke(); });

  // Doorway markers for the player to spot openings.
  ctx.fillStyle = 'rgba(110, 168, 255, 0.30)';
  const t = 0.18;
  for (const d of open) {
    switch (d.side) {
      case 'N': ctx.fillRect(originX + d.position,              originY - t / 2,                d.width, t); break;
      case 'S': ctx.fillRect(originX + d.position,              originY + room.height - t / 2,  d.width, t); break;
      case 'W': ctx.fillRect(originX - t / 2,                   originY + d.position,           t, d.width); break;
      case 'E': ctx.fillRect(originX + room.width - t / 2,      originY + d.position,           t, d.width); break;
    }
  }
}

function renderMazeRecursive(
  ctx: CanvasRenderingContext2D,
  maze: Maze,
  roomId: number,
  originX: number,
  originY: number,
  depth: number,
  fromDoor: DoorwayDef | null,
  chain: readonly ChainSeg[],
): void {
  const inst = roomById(maze, roomId);
  if (!inst) return;
  const room = inst.template;
  const open = openDoorwaysFor(maze, roomId);
  const blocked = room.doorways.filter((d) => !isDoorwayOpen(maze, roomId, d.id));

  if (state.debug) {
    state.debugInfo.rooms.push({ originX, originY, W: room.width, H: room.height, depth, roomId });
  }

  // Recurse FIRST (children draw before this room), then drawRoomAt this room
  // on top — post-order rendering keeps shallower rooms in front of deeper
  // ones when non-Euclidean placement makes their world bounds overlap.
  if (depth < PORTAL_MAX_DEPTH) {
    for (const d of open) {
      if (fromDoor && d.id === fromDoor.id) continue;

      const samples: { x: number; y: number; visible: boolean }[] | undefined =
        state.debug ? [] : undefined;
      const visible = isDoorwayVisible(
        room, d, originX, originY, state.player.x, state.player.y, chain, samples,
      );
      if (state.debug && samples) {
        for (const s of samples) state.debugInfo.samples.push({
          x: originX + s.x, y: originY + s.y, visible: s.visible, depth: depth + 1,
        });
      }
      if (!visible) continue;

      const partner = partnerOf(maze, roomId, d.id);
      if (!partner) continue;
      const partnerInst = roomById(maze, partner.roomId);
      if (!partnerInst) continue;
      const partnerDoor = doorwayOnRoom(partnerInst, partner.doorwayId);
      if (!partnerDoor) continue;

      const off = placeOffset(room, d, partnerInst.template, partnerDoor);
      const [ca, cb] = doorwayCorners(d, room, originX, originY);
      const frustum = buildFrustum(d, room, originX, originY, state.player.x, state.player.y, ca, cb);

      if (state.debug) {
        const apx = state.player.x, apy = state.player.y;
        const dax = ca.x - apx, day = ca.y - apy;
        const dbx = cb.x - apx, dby = cb.y - apy;
        const lena = Math.hypot(dax, day) || 1;
        const lenb = Math.hypot(dbx, dby) || 1;
        state.debugInfo.frustums.push({
          ax: apx, ay: apy,
          bx: apx + (dax / lena) * FRUSTUM_FAR, by: apy + (day / lena) * FRUSTUM_FAR,
          cx: apx + (dbx / lenb) * FRUSTUM_FAR, cy: apy + (dby / lenb) * FRUSTUM_FAR,
          depth: depth + 1,
        });
      }

      // Extend the chain with this doorway's world segment for the deeper
      // visibility check.
      const newChain: ChainSeg[] = [...chain, { ax: ca.x, ay: ca.y, bx: cb.x, by: cb.y }];

      ctx.save();
      ctx.clip(frustum);
      renderMazeRecursive(
        ctx, maze, partner.roomId,
        originX + off.tx, originY + off.ty,
        depth + 1, partnerDoor, newChain,
      );
      ctx.restore();
    }
  }

  // Draw THIS room on top of anything its children drew. The active clip
  // (this room's incoming frustum, if any) is still in effect.
  drawRoomAt(ctx, room, open, blocked, originX, originY, state.spray.get(roomId), specialFor(roomId));

  // If this room is the player's actual current room and we got here via a
  // loop in the maze graph (depth > 0), render the player sprite at the
  // looped instance too — gives the "I can see myself" effect. The active
  // frustum clip crops it to the visible-through-portals region.
  if (depth > 0 && roomId === state.player.currentRoomId) {
    drawPlayerSprite(ctx, originX + state.player.x, originY + state.player.y);
  }
}

// Quest render state for a room instance, or undefined if it isn't special.
function specialFor(roomId: number): RoomSpecial | undefined {
  if (!state.mode || state.mode.kind !== 'maze' || !state.quest) return undefined;
  const inst = roomById(state.mode.maze, roomId);
  if (!inst?.role) return undefined;
  if (inst.role === 'switch') {
    return { role: 'switch', color: (inst.switchColor ?? 0) as ColorIndex, on: state.quest.isSwitchPressed(roomId) };
  }
  return { role: 'exit', color: 0, on: state.quest.isExitUnlocked() };
}

function drawPlayerSprite(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  const tt = state.tilesetTransparent;
  if (!tt.complete || tt.naturalWidth === 0) return;
  const { x: sx, y: sy } = tilePixelOffset(PLAYER_SPRITE_ID);
  const size = PLAYER_SPRITE_SIZE;
  ctx.drawImage(tt, sx, sy, TILE_SIZE, TILE_SIZE, x - size / 2, y - size / 2, size, size);
}

function render(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): void {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const player = state.player;
  const scale = PIXELS_PER_TILE * dpr;
  const cx = canvas.width / 2 - player.x * scale;
  const cy = canvas.height / 2 - player.y * scale;
  ctx.setTransform(scale, 0, 0, scale, cx, cy);

  if (!state.mode) return;

  if (state.debug) state.debugInfo = { rooms: [], samples: [], frustums: [] };

  if (state.mode.kind === 'single') {
    const room = state.mode.room;
    drawRoomAt(ctx, room, [], room.doorways, 0, 0);
  } else {
    renderMazeRecursive(ctx, state.mode.maze, state.player.currentRoomId, 0, 0, 0, null, []);
  }

  // Player sprite at the player's actual position (always on top, unclipped).
  drawPlayerSprite(ctx, player.x, player.y);

  if (state.debug) drawDebugOverlay(ctx);
}

const DEBUG_COLORS = ['#6ea8ff', '#7be3a5', '#e6e07b', '#e6a07b', '#e67b9a', '#b07be6'];

function drawDebugOverlay(ctx: CanvasRenderingContext2D): void {
  const info = state.debugInfo;

  // Room bounding boxes by depth.
  ctx.lineWidth = 0.06;
  for (const r of info.rooms) {
    const col = DEBUG_COLORS[Math.min(r.depth, DEBUG_COLORS.length - 1)]!;
    ctx.strokeStyle = col;
    ctx.strokeRect(r.originX + 0.05, r.originY + 0.05, r.W - 0.1, r.H - 0.1);
    // Depth label in the top-left of the rect.
    ctx.fillStyle = col;
    ctx.font = '0.5px system-ui, sans-serif';
    ctx.fillText(`d${r.depth} #${r.roomId}`, r.originX + 0.15, r.originY + 0.55);
  }

  // Frustums (translucent).
  for (const f of info.frustums) {
    const col = DEBUG_COLORS[Math.min(f.depth, DEBUG_COLORS.length - 1)]!;
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(f.ax, f.ay);
    ctx.lineTo(f.bx, f.by);
    ctx.lineTo(f.cx, f.cy);
    ctx.closePath();
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // LOS sample points.
  for (const s of info.samples) {
    ctx.fillStyle = s.visible ? '#7be3a5' : '#e67b7b';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 0.09, 0, Math.PI * 2);
    ctx.fill();
  }

  // Player crosshair.
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.04;
  const px = state.player.x, py = state.player.y;
  ctx.beginPath();
  ctx.moveTo(px - 0.3, py); ctx.lineTo(px + 0.3, py);
  ctx.moveTo(px, py - 0.3); ctx.lineTo(px, py + 0.3);
  ctx.stroke();
}

function update(dt: number): void {
  if (!state.mode) return;

  // Spray the player's current cell while Space is held (hold = trail, tap =
  // one cell). Maze mode only — marks are keyed by room instance.
  if (state.keys.has('Space') && state.mode.kind === 'maze') {
    state.spray.mark(
      state.player.currentRoomId,
      Math.floor(state.player.x),
      Math.floor(state.player.y),
      state.activeColor,
    );
  }

  // Movement. Uniform speed — no sprint (keeps the quest's per-leg timer honest).
  let dx = 0, dy = 0;
  if (state.keys.has('KeyW') || state.keys.has('ArrowUp'))    dy -= 1;
  if (state.keys.has('KeyS') || state.keys.has('ArrowDown'))  dy += 1;
  if (state.keys.has('KeyA') || state.keys.has('ArrowLeft'))  dx -= 1;
  if (state.keys.has('KeyD') || state.keys.has('ArrowRight')) dx += 1;
  if (dx !== 0 || dy !== 0) {
    const len = Math.hypot(dx, dy);
    dx /= len; dy /= len;
    const step = state.player.speed * dt;
    if (state.mode.kind === 'single') {
      movePlayer(state.mode.room, state.player as Player, dx * step, dy * step);
    } else {
      const prevRoom = state.player.currentRoomId;
      stepMazePlayer(state.mode.maze, state.player, dx * step, dy * step);
      if (state.player.currentRoomId !== prevRoom) updateRoomInfo();
    }
  }

  // Quest must advance every frame (timer ticks even while standing still).
  if (state.quest && state.mode.kind === 'maze') handleQuest(state.mode.maze, dt);
}

// Contact-trigger the current room's switch/exit cell (edge-triggered, one fire
// per entry), advance the leg timer, and refresh the HUD / win overlay.
function handleQuest(maze: Maze, dt: number): void {
  const quest = state.quest!;
  const roomId = state.player.currentRoomId;
  const inst = roomById(maze, roomId);

  let onKey: string | null = null;
  if (inst?.role) {
    const tileId = inst.role === 'switch' ? SWITCH_TILE : EXIT_TILE_LOCKED;
    const cell = findTileCell(inst.template, tileId);
    if (cell) {
      const cx = Math.floor(state.player.x), cy = Math.floor(state.player.y);
      if (cx === cell.cx && cy === cell.cy) onKey = `${roomId}:${cx},${cy}`;
    }
  }
  if (onKey && onKey !== state.lastInteract) {
    if (inst!.role === 'switch') quest.pressSwitch(roomId);
    else quest.tryExit(roomId);
  }
  state.lastInteract = onKey;

  if (quest.tick(dt) === 'fail') {
    setStatus('Out of time — switches reset. Press any switch to restart.');
  }
  if (quest.phase === 'won') showWin();
  updateQuestHud();
}

async function main(): Promise<void> {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D context');

  const ro = new ResizeObserver(() => resizeCanvas(canvas));
  ro.observe(canvas);
  resizeCanvas(canvas);

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.code === 'KeyD' || e.key === 'D' || e.key === 'd')) {
      state.debug = !state.debug;
      setStatus(`Debug overlay ${state.debug ? 'on' : 'off'}`);
      e.preventDefault();
      return;
    }
    // Spray color: 1-6 picks directly, Q cycles to the next.
    if (e.code >= 'Digit1' && e.code <= 'Digit6') {
      setActiveColor((Number(e.code.slice(5)) - 1) as ColorIndex);
      return;
    }
    if (e.code === 'KeyQ' && !e.repeat) {
      setActiveColor(((state.activeColor + 1) % SPRAY_COLOR_COUNT) as ColorIndex);
      return;
    }
    state.keys.add(e.code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) || e.code === 'Space') e.preventDefault();
  });
  window.addEventListener('keyup', (e) => state.keys.delete(e.code));
  window.addEventListener('blur', () => state.keys.clear());

  setStatus('Loading tilesets…');
  [state.tileset, state.tilesetTransparent] = await Promise.all([
    loadImage(TILESET_URL),
    loadImage(TILESET_TRANSPARENT_URL),
  ]);
  state.sprayTints = buildTileTints(state.tilesetTransparent, SPRAY_SPRITE_ID);
  state.switchTintsOff = buildTileTints(state.tilesetTransparent, SWITCH_TILE);
  state.switchTintsOn = buildTileTints(state.tilesetTransparent, SWITCH_TILE_ON);
  setActiveColor(0);

  const params = new URLSearchParams(window.location.search);
  const singleRoom = params.get('room');
  const roomCountParam = parseInt(params.get('n') ?? '', 10);
  const roomCount = Number.isFinite(roomCountParam) && roomCountParam > 0 ? roomCountParam : 12;

  // Quest difficulty from URL (homepage links set these). Clamp switches to the
  // 6-color palette.
  const sParam = parseInt(params.get('s') ?? '', 10);
  questParams.switchCount = Number.isFinite(sParam) ? Math.max(0, Math.min(SPRAY_COLOR_COUNT, sParam)) : 0;
  const mParam = parseFloat(params.get('m') ?? '');
  questParams.margin = Number.isFinite(mParam) && mParam > 0 ? mParam : 1.5;
  questParams.forceRedraw = params.get('redraw') === '1';

  const btnRegen = document.getElementById('btn-regen');
  if (btnRegen) btnRegen.addEventListener('click', () => { void loadMaze(roomCount); });
  const btnWin = document.getElementById('btn-win-restart');
  if (btnWin) btnWin.addEventListener('click', () => { void loadMaze(roomCount); });

  if (singleRoom) {
    setStatus(`Loading room ${singleRoom}…`);
    await loadSingleRoom(singleRoom);
  } else {
    setStatus('Generating maze…');
    await loadMaze(roomCount);
  }

  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - state.lastTime) / 1000);
    state.lastTime = now;
    update(dt);
    render(canvas, ctx);
    requestAnimationFrame(loop);
  };
  state.lastTime = performance.now();
  requestAnimationFrame(loop);
}

void main().catch((e) => {
  setStatus(`Error: ${(e as Error).message}`);
  console.error(e);
});
