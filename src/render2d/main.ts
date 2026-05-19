import { TILESET_URL, TILE_SIZE, tilePixelOffset } from '../core/tileset';
import { loadRoom, loadRoomList } from '../core/roomLoader';
import { makePlayer, movePlayer, pickSpawn, type Player } from '../core/player';
import type { RoomTemplate } from '../core/roomTemplate';

// World units = tile units. PIXELS_PER_TILE is the on-screen size of one tile.
const PIXELS_PER_TILE = 40;

interface State {
  room: RoomTemplate | null;
  player: Player;
  tileset: HTMLImageElement;
  keys: Set<string>;
  lastTime: number;
}

const state: State = {
  room: null,
  player: makePlayer(0, 0),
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

async function setRoom(id: string): Promise<void> {
  const room = await loadRoom(id);
  state.room = room;
  const spawn = pickSpawn(room);
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  setStatus(`Loaded ${id} (${room.width}×${room.height})`);
  updateRoomInfo();
  saveLastRoom(id);
}

function setStatus(msg: string): void {
  const el = document.getElementById('status');
  if (el) el.textContent = msg;
}

function updateRoomInfo(): void {
  const el = document.getElementById('room-info');
  if (!el || !state.room) return;
  const r = state.room;
  const blocked = r.walkable.flat().filter((w) => w === false).length;
  el.innerHTML = `<b>${r.id}</b> · ${r.width}×${r.height} · ${r.doorways.length} doorways · ${blocked} blocked cells`;
}

function saveLastRoom(id: string): void {
  try { localStorage.setItem('render2d.lastRoom', id); } catch {}
}
function loadLastRoom(): string | null {
  try { return localStorage.getItem('render2d.lastRoom'); } catch { return null; }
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

  const { room, player } = state;
  if (!room) return;

  // World-to-screen transform: player at screen centre, 1 tile = PIXELS_PER_TILE * dpr.
  const scale = PIXELS_PER_TILE * dpr;
  const cx = canvas.width / 2 - player.x * scale;
  const cy = canvas.height / 2 - player.y * scale;
  ctx.setTransform(scale, 0, 0, scale, cx, cy);

  // 1) Default floor under the whole interior.
  ctx.fillStyle = '#2c2f38';
  ctx.fillRect(0, 0, room.width, room.height);

  // 2) Painted tiles from the tilesheet.
  const tileset = state.tileset;
  if (tileset.complete && tileset.naturalWidth > 0) {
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

  // 3) Blocked (non-walkable) overlay so authors can see collision shape.
  ctx.fillStyle = 'rgba(217, 107, 107, 0.18)';
  ctx.strokeStyle = 'rgba(217, 107, 107, 0.5)';
  ctx.lineWidth = 0.06;
  for (let y = 0; y < room.height; y++) {
    const row = room.walkable[y]!;
    for (let x = 0; x < room.width; x++) {
      if (row[x] === false) {
        ctx.fillRect(x, y, 1, 1);
        ctx.strokeRect(x + 0.04, y + 0.04, 0.92, 0.92);
      }
    }
  }

  // 4) Outer perimeter with doorway openings cut out.
  drawPerimeter(ctx, room);

  // 5) Player.
  ctx.fillStyle = '#6ea8ff';
  ctx.beginPath();
  ctx.arc(player.x, player.y, player.radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#15171c';
  ctx.lineWidth = 0.05;
  ctx.stroke();

  ctx.fillStyle = '#15171c';
  ctx.beginPath();
  ctx.arc(player.x, player.y - player.radius * 0.45, 0.06, 0, Math.PI * 2);
  ctx.fill();
}

function drawPerimeter(ctx: CanvasRenderingContext2D, room: RoomTemplate): void {
  const open: Record<'N' | 'S' | 'E' | 'W', [number, number][]> = { N: [], S: [], E: [], W: [] };
  for (const d of room.doorways) {
    open[d.side].push([d.position, d.position + d.width]);
  }

  ctx.strokeStyle = '#1a1d23';
  ctx.lineWidth = 0.12;

  const drawWith = (
    cuts: [number, number][],
    full: [number, number],
    line: (a: number, b: number) => void,
  ): void => {
    const sorted = [...cuts].sort((a, b) => a[0] - b[0]);
    let cursor = full[0];
    for (const [a, b] of sorted) {
      if (a > cursor) line(cursor, a);
      cursor = Math.max(cursor, b);
    }
    if (cursor < full[1]) line(cursor, full[1]);
  };

  drawWith(open.N, [0, room.width], (a, b) => {
    ctx.beginPath(); ctx.moveTo(a, 0); ctx.lineTo(b, 0); ctx.stroke();
  });
  drawWith(open.S, [0, room.width], (a, b) => {
    ctx.beginPath(); ctx.moveTo(a, room.height); ctx.lineTo(b, room.height); ctx.stroke();
  });
  drawWith(open.W, [0, room.height], (a, b) => {
    ctx.beginPath(); ctx.moveTo(0, a); ctx.lineTo(0, b); ctx.stroke();
  });
  drawWith(open.E, [0, room.height], (a, b) => {
    ctx.beginPath(); ctx.moveTo(room.width, a); ctx.lineTo(room.width, b); ctx.stroke();
  });

  // Doorway openings highlighted (will become portal frames in Phase 4).
  ctx.fillStyle = 'rgba(110, 168, 255, 0.35)';
  const t = 0.18;
  for (const d of room.doorways) {
    switch (d.side) {
      case 'N': ctx.fillRect(d.position, -t / 2, d.width, t); break;
      case 'S': ctx.fillRect(d.position, room.height - t / 2, d.width, t); break;
      case 'W': ctx.fillRect(-t / 2, d.position, t, d.width); break;
      case 'E': ctx.fillRect(room.width - t / 2, d.position, t, d.width); break;
    }
  }
}

function update(dt: number): void {
  if (!state.room) return;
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
  movePlayer(state.room, state.player, dx * step, dy * step);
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

  setStatus('Loading room list…');
  const ids = await loadRoomList();
  const select = document.getElementById('room-picker') as HTMLSelectElement;
  select.innerHTML = ids.map((id) => `<option value="${id}">${id}</option>`).join('');
  select.addEventListener('change', () => {
    void setRoom(select.value).catch((e) => setStatus(`Error: ${(e as Error).message}`));
  });

  const fromUrl = new URLSearchParams(window.location.search).get('room');
  const last = loadLastRoom();
  const initial = (fromUrl && ids.includes(fromUrl)) ? fromUrl
                : (last && ids.includes(last)) ? last
                : ids[0];
  if (!initial) {
    setStatus('No rooms found. Author some in /editor.html first.');
    return;
  }
  select.value = initial;
  await setRoom(initial);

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
