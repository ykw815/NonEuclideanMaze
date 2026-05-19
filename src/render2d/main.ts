import { TILESET_URL, TILE_SIZE, tilePixelOffset } from '../core/tileset';
import { loadRoom, loadRoomList } from '../core/roomLoader';
import {
  makePlayer, movePlayer, pickSpawn, stepMazePlayer,
  type Player, type MazePlayer,
} from '../core/player';
import type { RoomTemplate } from '../core/roomTemplate';
import type { DoorwayDef } from '../core/doorway';
import type { Maze } from '../core/mazeGraph';
import { roomById, openDoorwaysFor, isDoorwayOpen } from '../core/mazeGraph';
import { generateMaze } from '../core/generator';

const PIXELS_PER_TILE = 40;
const PLAYER_SPRITE_ID = 318;   // Kenney 1-bit pack, picked by author.
const PLAYER_SPRITE_SIZE = 1.1; // tile units; slightly larger than the collision circle.

type Mode = { kind: 'single'; room: RoomTemplate } | { kind: 'maze'; maze: Maze };

interface State {
  mode: Mode | null;
  player: MazePlayer;
  tileset: HTMLImageElement;
  keys: Set<string>;
  lastTime: number;
}

const state: State = {
  mode: null,
  player: { ...makePlayer(0, 0), currentRoomId: 0 },
  tileset: new Image(),
  keys: new Set(),
  lastTime: performance.now(),
};

async function loadTileset(): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load tileset ${TILESET_URL}`));
    img.src = TILESET_URL;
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

function openDoorways(): DoorwayDef[] {
  if (!state.mode) return [];
  if (state.mode.kind === 'single') return [];
  return openDoorwaysFor(state.mode.maze, state.player.currentRoomId);
}

function blockedDoorwaysForCurrentRoom(): DoorwayDef[] {
  if (!state.mode || state.mode.kind !== 'maze') return [];
  const room = currentRoom();
  if (!room) return [];
  const maze = state.mode.maze;
  const rid = state.player.currentRoomId;
  return room.doorways.filter((d) => !isDoorwayOpen(maze, rid, d.id));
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

async function loadMaze(roomCount: number, seedId?: string): Promise<void> {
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

  // If a seed room was requested, prefer starting in a room of that template.
  let startId = maze.startRoomId;
  if (seedId) {
    const match = maze.rooms.find((r) => r.template.id === seedId);
    if (match) startId = match.id;
  }
  const startInst = roomById(maze, startId)!;
  const spawn = pickSpawn(startInst.template);
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.currentRoomId = startId;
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

function render(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): void {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const room = currentRoom();
  const player = state.player;
  if (!room) return;

  const scale = PIXELS_PER_TILE * dpr;
  const cx = canvas.width / 2 - player.x * scale;
  const cy = canvas.height / 2 - player.y * scale;
  ctx.setTransform(scale, 0, 0, scale, cx, cy);

  // 1) Default floor.
  ctx.fillStyle = '#2c2f38';
  ctx.fillRect(0, 0, room.width, room.height);

  // 2) Painted tiles.
  const tileset = state.tileset;
  const tsReady = tileset.complete && tileset.naturalWidth > 0;
  if (tsReady) {
    ctx.imageSmoothingEnabled = false;
    for (let y = 0; y < room.height; y++) {
      const row = room.tiles[y]!;
      for (let x = 0; x < room.width; x++) {
        const t = row[x];
        if (t === null || t === undefined) continue;
        const { x: sx, y: sy } = tilePixelOffset(t);
        ctx.drawImage(tileset, sx, sy, TILE_SIZE, TILE_SIZE, x, y, 1, 1);
      }
    }
  }

  // 3) Perimeter walls (with gaps for open doorways), then doorway markers
  //    for any blocked doorway so the player can still see them as walls.
  drawPerimeter(ctx, room, openDoorways(), blockedDoorwaysForCurrentRoom());

  // 4) Player sprite (tile #318), drawn centred at the player position.
  if (tsReady) {
    const { x: sx, y: sy } = tilePixelOffset(PLAYER_SPRITE_ID);
    const size = PLAYER_SPRITE_SIZE;
    ctx.drawImage(
      tileset, sx, sy, TILE_SIZE, TILE_SIZE,
      player.x - size / 2, player.y - size / 2, size, size,
    );
  }
}

function drawPerimeter(
  ctx: CanvasRenderingContext2D,
  room: RoomTemplate,
  open: DoorwayDef[],
  blocked: DoorwayDef[],
): void {
  // Build per-side "open" intervals so we can cut gaps in the perimeter line.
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

  drawWith('N', [0, room.width], (a, b) => { ctx.beginPath(); ctx.moveTo(a, 0); ctx.lineTo(b, 0); ctx.stroke(); });
  drawWith('S', [0, room.width], (a, b) => { ctx.beginPath(); ctx.moveTo(a, room.height); ctx.lineTo(b, room.height); ctx.stroke(); });
  drawWith('W', [0, room.height], (a, b) => { ctx.beginPath(); ctx.moveTo(0, a); ctx.lineTo(0, b); ctx.stroke(); });
  drawWith('E', [0, room.height], (a, b) => { ctx.beginPath(); ctx.moveTo(room.width, a); ctx.lineTo(room.width, b); ctx.stroke(); });

  // Faint marker on each open doorway so they're easy to spot during playtest.
  ctx.fillStyle = 'rgba(110, 168, 255, 0.30)';
  const t = 0.18;
  for (const d of open) {
    switch (d.side) {
      case 'N': ctx.fillRect(d.position, -t / 2, d.width, t); break;
      case 'S': ctx.fillRect(d.position, room.height - t / 2, d.width, t); break;
      case 'W': ctx.fillRect(-t / 2, d.position, t, d.width); break;
      case 'E': ctx.fillRect(room.width - t / 2, d.position, t, d.width); break;
    }
  }
  // Blocked doorways drawn as the same dark wall line they actually are.
  ctx.strokeStyle = '#1a1d23';
  for (const d of blocked) {
    switch (d.side) {
      case 'N': ctx.beginPath(); ctx.moveTo(d.position, 0); ctx.lineTo(d.position + d.width, 0); ctx.stroke(); break;
      case 'S': ctx.beginPath(); ctx.moveTo(d.position, room.height); ctx.lineTo(d.position + d.width, room.height); ctx.stroke(); break;
      case 'W': ctx.beginPath(); ctx.moveTo(0, d.position); ctx.lineTo(0, d.position + d.width); ctx.stroke(); break;
      case 'E': ctx.beginPath(); ctx.moveTo(room.width, d.position); ctx.lineTo(room.width, d.position + d.width); ctx.stroke(); break;
    }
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

  setStatus('Loading tileset…');
  state.tileset = await loadTileset();

  const params = new URLSearchParams(window.location.search);
  const singleRoom = params.get('room');
  const roomCountParam = parseInt(params.get('n') ?? '', 10);
  const roomCount = Number.isFinite(roomCountParam) && roomCountParam > 0 ? roomCountParam : 12;

  // Buttons for regenerating / switching mode.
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
