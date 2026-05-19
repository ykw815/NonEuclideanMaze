import { TILESET_URL, TILESET_TRANSPARENT_URL, TILE_SIZE, tilePixelOffset } from '../core/tileset';
import { loadRoom, loadRoomList } from '../core/roomLoader';
import {
  makePlayer, movePlayer, pickSpawn, stepMazePlayer,
  type Player, type MazePlayer,
} from '../core/player';
import type { RoomTemplate } from '../core/roomTemplate';
import type { DoorwayDef } from '../core/doorway';
import type { Maze } from '../core/mazeGraph';
import { roomById, openDoorwaysFor, isDoorwayOpen, partnerOf, doorwayOnRoom } from '../core/mazeGraph';
import { generateMaze } from '../core/generator';

const PIXELS_PER_TILE = 40;
const PLAYER_SPRITE_ID = 318;       // Kenney 1-bit pack (transparent variant).
const BLOCKED_DOOR_SPRITE_ID = 550; // Locked-door sprite drawn over blocked doorways.
const PLAYER_SPRITE_SIZE = 1.1;     // tile units; slightly larger than collision circle.
const PORTAL_MAX_DEPTH = 3;         // how many rooms past the current one to render through portals.
const FRUSTUM_EXTEND = 120;         // how far to extend the visible-cone past doorway corners.

type Mode = { kind: 'single'; room: RoomTemplate } | { kind: 'maze'; maze: Maze };

interface State {
  mode: Mode | null;
  player: MazePlayer;
  tileset: HTMLImageElement;            // colored_packed.png — opaque-background tiles for rooms.
  tilesetTransparent: HTMLImageElement; // colored-transparent_packed.png — for sprites/overlays.
  keys: Set<string>;
  lastTime: number;
}

const state: State = {
  mode: null,
  player: { ...makePlayer(0, 0), currentRoomId: 0 },
  tileset: new Image(),
  tilesetTransparent: new Image(),
  keys: new Set(),
  lastTime: performance.now(),
};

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
  const pool: RoomTemplate[] = [];
  for (const id of ids) pool.push(await loadRoom(id));
  if (pool.length === 0) {
    setStatus('No rooms in /rooms — author some first.');
    return;
  }
  const { maze, attempts, twoOptSwaps } = generateMaze({
    pool,
    roomCount,
    maxRetries: 30,
  });

  const startInst = roomById(maze, maze.startRoomId)!;
  const spawn = pickSpawn(startInst.template);
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.currentRoomId = maze.startRoomId;
  state.mode = { kind: 'maze', maze };
  setStatus(`Generated ${maze.rooms.length} rooms · ${maze.connections.length} connections (attempts ${attempts}, 2-opt ${twoOptSwaps})`);
  updateRoomInfo();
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

// Build a triangular frustum (apex at the player) extending from the two
// doorway corners "to infinity". Used as a canvas clip so only what the player
// can see through the doorway gets drawn at the next recursion level.
function buildFrustum(
  px: number, py: number,
  ca: { x: number; y: number },
  cb: { x: number; y: number },
): Path2D {
  const fax = px + (ca.x - px) * FRUSTUM_EXTEND;
  const fay = py + (ca.y - py) * FRUSTUM_EXTEND;
  const fbx = px + (cb.x - px) * FRUSTUM_EXTEND;
  const fby = py + (cb.y - py) * FRUSTUM_EXTEND;
  const path = new Path2D();
  path.moveTo(px, py);
  path.lineTo(fax, fay);
  path.lineTo(fbx, fby);
  path.closePath();
  return path;
}

function drawRoomAt(
  ctx: CanvasRenderingContext2D,
  room: RoomTemplate,
  openDoors: DoorwayDef[],
  blockedDoors: DoorwayDef[],
  originX: number,
  originY: number,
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
        const t = row[x];
        if (t === null || t === undefined) continue;
        const { x: sx, y: sy } = tilePixelOffset(t);
        ctx.drawImage(tileset, sx, sy, TILE_SIZE, TILE_SIZE, originX + x, originY + y, 1, 1);
      }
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
  fromDoorId: string | null,
): void {
  const inst = roomById(maze, roomId);
  if (!inst) return;
  const room = inst.template;
  const open = openDoorwaysFor(maze, roomId);
  const blocked = room.doorways.filter((d) => !isDoorwayOpen(maze, roomId, d.id));

  drawRoomAt(ctx, room, open, blocked, originX, originY);

  if (depth >= PORTAL_MAX_DEPTH) return;

  for (const d of open) {
    if (d.id === fromDoorId) continue;
    const partner = partnerOf(maze, roomId, d.id);
    if (!partner) continue;
    const partnerInst = roomById(maze, partner.roomId);
    if (!partnerInst) continue;
    const partnerDoor = doorwayOnRoom(partnerInst, partner.doorwayId);
    if (!partnerDoor) continue;

    const off = placeOffset(room, d, partnerInst.template, partnerDoor);
    const [ca, cb] = doorwayCorners(d, room, originX, originY);
    const frustum = buildFrustum(state.player.x, state.player.y, ca, cb);

    ctx.save();
    ctx.clip(frustum);
    renderMazeRecursive(
      ctx, maze, partner.roomId,
      originX + off.tx, originY + off.ty,
      depth + 1, partnerDoor.id,
    );
    ctx.restore();
  }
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

  if (state.mode.kind === 'single') {
    const room = state.mode.room;
    drawRoomAt(ctx, room, [], room.doorways, 0, 0);
  } else {
    renderMazeRecursive(ctx, state.mode.maze, state.player.currentRoomId, 0, 0, 0, null);
  }

  // Player sprite (always on top, unclipped).
  const tt = state.tilesetTransparent;
  if (tt.complete && tt.naturalWidth > 0) {
    const { x: sx, y: sy } = tilePixelOffset(PLAYER_SPRITE_ID);
    const size = PLAYER_SPRITE_SIZE;
    ctx.drawImage(
      tt, sx, sy, TILE_SIZE, TILE_SIZE,
      player.x - size / 2, player.y - size / 2, size, size,
    );
  }
}

function update(dt: number): void {
  if (!state.mode) return;
  let dx = 0, dy = 0;
  if (state.keys.has('KeyW') || state.keys.has('ArrowUp'))    dy -= 1;
  if (state.keys.has('KeyS') || state.keys.has('ArrowDown'))  dy += 1;
  if (state.keys.has('KeyA') || state.keys.has('ArrowLeft'))  dx -= 1;
  if (state.keys.has('KeyD') || state.keys.has('ArrowRight')) dx += 1;
  if (dx === 0 && dy === 0) return;
  const len = Math.hypot(dx, dy);
  dx /= len; dy /= len;
  const boost = state.keys.has('ShiftLeft') || state.keys.has('ShiftRight') ? 1.8 : 1;
  const step = state.player.speed * boost * dt;

  if (state.mode.kind === 'single') {
    movePlayer(state.mode.room, state.player as Player, dx * step, dy * step);
  } else {
    const prevRoom = state.player.currentRoomId;
    stepMazePlayer(state.mode.maze, state.player, dx * step, dy * step);
    if (state.player.currentRoomId !== prevRoom) updateRoomInfo();
  }
}

async function main(): Promise<void> {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D context');

  const ro = new ResizeObserver(() => resizeCanvas(canvas));
  ro.observe(canvas);
  resizeCanvas(canvas);

  window.addEventListener('keydown', (e) => {
    state.keys.add(e.code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => state.keys.delete(e.code));
  window.addEventListener('blur', () => state.keys.clear());

  setStatus('Loading tilesets…');
  [state.tileset, state.tilesetTransparent] = await Promise.all([
    loadImage(TILESET_URL),
    loadImage(TILESET_TRANSPARENT_URL),
  ]);

  const params = new URLSearchParams(window.location.search);
  const singleRoom = params.get('room');
  const roomCountParam = parseInt(params.get('n') ?? '', 10);
  const roomCount = Number.isFinite(roomCountParam) && roomCountParam > 0 ? roomCountParam : 12;

  const btnRegen = document.getElementById('btn-regen');
  if (btnRegen) btnRegen.addEventListener('click', () => { void loadMaze(roomCount); });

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
