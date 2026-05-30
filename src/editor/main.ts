import type { DoorSide, DoorwayDef } from '../core/doorway';
import type { RoomTemplate, TileId } from '../core/roomTemplate';
import {
  clampRoomDim,
  makeEmptyRoom,
  normalizeRoom,
  resizeRoom,
  validateRoom,
} from '../core/roomTemplate';
import { TILE_COUNT, TILESET_URL, isValidTileId, tilePixelOffset } from '../core/tileset';
import { baseUrl } from '../core/baseUrl';

let currentRoom: RoomTemplate | null = null;
let roomList: string[] = [];
let dirty = false;
let selectedTileId: TileId = null;

const $roomList = document.getElementById('room-list') as HTMLUListElement;
const $btnNew = document.getElementById('btn-new') as HTMLButtonElement;
const $btnSave = document.getElementById('btn-save') as HTMLButtonElement;
const $btnDelete = document.getElementById('btn-delete') as HTMLButtonElement;
const $btnDuplicate = document.getElementById('btn-duplicate') as HTMLButtonElement;
const $btnClearSelection = document.getElementById('btn-clear-selection') as HTMLButtonElement;
const $roomId = document.getElementById('room-id') as HTMLInputElement;
const $roomW = document.getElementById('room-w') as HTMLInputElement;
const $roomH = document.getElementById('room-h') as HTMLInputElement;
const $grid = document.getElementById('grid') as HTMLDivElement;
const $status = document.getElementById('status') as HTMLSpanElement;
const $issues = document.getElementById('issues') as HTMLUListElement;
const $summary = document.getElementById('summary') as HTMLUListElement;
const $palette = document.getElementById('palette') as HTMLDivElement;
const $selectedTile = document.getElementById('selected-tile') as HTMLDivElement;
const $selectedTileId = document.getElementById('selected-tile-id') as HTMLSpanElement;

document.documentElement.style.setProperty('--tileset-url', `url("${TILESET_URL}")`);

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// ---------- API ----------

async function fetchRoomList(): Promise<string[]> {
  const res = await fetch(baseUrl('api/rooms'));
  if (!res.ok) throw new Error('Failed to list rooms');
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

async function fetchRoom(id: string): Promise<RoomTemplate> {
  const res = await fetch(baseUrl(`api/rooms/${encodeURIComponent(id)}`));
  if (!res.ok) throw new Error(`Failed to load room ${id}`);
  const raw = (await res.json()) as Record<string, unknown> & { id: string };
  return normalizeRoom(raw);
}

async function saveRoom(room: RoomTemplate): Promise<void> {
  const res = await fetch(baseUrl(`api/rooms/${encodeURIComponent(room.id)}`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(room),
  });
  if (!res.ok) throw new Error(await res.text());
}

async function deleteRoomOnServer(id: string): Promise<void> {
  const res = await fetch(baseUrl(`api/rooms/${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}

// ---------- Status / dirty ----------

function setStatus(text: string, kind: 'ok' | 'dirty' | 'error' | '' = ''): void {
  $status.textContent = text;
  $status.className = kind;
}

function markDirty(): void {
  dirty = true;
  setStatus('Unsaved changes', 'dirty');
  renderRoomList();
}

function markClean(): void {
  dirty = false;
  setStatus('Saved', 'ok');
  renderRoomList();
}

// ---------- Room list ----------

function renderRoomList(): void {
  $roomList.innerHTML = '';
  const seen = new Set<string>();
  for (const id of roomList) {
    seen.add(id);
    const li = document.createElement('li');
    li.textContent = id;
    if (currentRoom?.id === id) {
      li.classList.add('active');
      if (dirty) li.classList.add('dirty');
    }
    li.onclick = () => loadRoom(id);
    $roomList.appendChild(li);
  }
  if (currentRoom && !seen.has(currentRoom.id)) {
    const li = document.createElement('li');
    li.textContent = currentRoom.id;
    li.classList.add('active');
    if (dirty) li.classList.add('dirty');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = 'new';
    li.appendChild(meta);
    $roomList.appendChild(li);
  }
}

// ---------- Doorway helpers ----------

function makeDoorwayId(side: DoorSide, position: number): string {
  return `${side.toLowerCase()}${position}`;
}

function findDoorwayCovering(room: RoomTemplate, side: DoorSide, position: number): DoorwayDef | null {
  for (const d of room.doorways) {
    if (d.side !== side) continue;
    if (position >= d.position && position < d.position + d.width) return d;
  }
  return null;
}

function toggleDoorway(side: DoorSide, position: number): void {
  if (!currentRoom) return;
  const existing = findDoorwayCovering(currentRoom, side, position);
  if (existing) {
    currentRoom.doorways = currentRoom.doorways.filter((d) => d !== existing);
  } else {
    currentRoom.doorways.push({
      id: makeDoorwayId(side, position),
      side,
      position,
      width: 1,
    });
  }
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

// ---------- Interior cell ops ----------

function paintTile(ix: number, iy: number): void {
  if (!currentRoom) return;
  const row = currentRoom.tiles[iy];
  if (!row) return;
  if (row[ix] === selectedTileId) return;
  row[ix] = selectedTileId;
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

function toggleWalkable(ix: number, iy: number): void {
  if (!currentRoom) return;
  const row = currentRoom.walkable[iy];
  if (!row) return;
  row[ix] = !row[ix];
  markDirty();
  renderGrid();
  renderSummary();
}

// ---------- Grid render ----------

function renderGrid(): void {
  $grid.innerHTML = '';
  if (!currentRoom) return;
  const { width: W, height: H, doorways, tiles, walkable } = currentRoom;

  // Build perimeter doorway lookup keyed by "side:position".
  const doorAt = new Set<string>();
  for (const d of doorways) {
    for (let i = 0; i < d.width; i++) {
      doorAt.add(`${d.side}:${d.position + i}`);
    }
  }

  // Editor grid = (W + 2) × (H + 2): interior with 1-cell perimeter chrome.
  $grid.style.gridTemplateColumns = `repeat(${W + 2}, 36px)`;

  for (let ey = 0; ey < H + 2; ey++) {
    for (let ex = 0; ex < W + 2; ex++) {
      const cell = document.createElement('div');
      cell.className = 'cell';

      const inInteriorX = ex >= 1 && ex <= W;
      const inInteriorY = ey >= 1 && ey <= H;

      if (inInteriorX && inInteriorY) {
        // INTERIOR cell — data
        const ix = ex - 1;
        const iy = ey - 1;
        cell.classList.add('interior');
        const tile = tiles[iy]?.[ix] ?? null;
        const walk = walkable[iy]?.[ix] ?? true;
        if (!walk) cell.classList.add('blocked');
        if (tile !== null) {
          cell.classList.add('has-tile');
          const { x: px, y: py } = tilePixelOffset(tile);
          cell.style.backgroundPosition = `-${px * 2.25}px -${py * 2.25}px`;
        }
        cell.onclick = () => paintTile(ix, iy);
        cell.oncontextmenu = (e) => {
          e.preventDefault();
          toggleWalkable(ix, iy);
        };
      } else {
        // PERIMETER cell — editor chrome only
        const isCorner =
          (ex === 0 || ex === W + 1) && (ey === 0 || ey === H + 1);
        if (isCorner) {
          cell.classList.add('perim-corner');
        } else {
          let side: DoorSide;
          let position: number;
          if (ey === 0) {
            side = 'N';
            position = ex - 1;
          } else if (ey === H + 1) {
            side = 'S';
            position = ex - 1;
          } else if (ex === 0) {
            side = 'W';
            position = ey - 1;
          } else {
            side = 'E';
            position = ey - 1;
          }
          if (doorAt.has(`${side}:${position}`)) {
            cell.classList.add('perim-door');
            cell.textContent = side;
          } else {
            cell.classList.add('perim-wall');
          }
          const s = side;
          const p = position;
          cell.onclick = () => toggleDoorway(s, p);
        }
      }
      $grid.appendChild(cell);
    }
  }
}

// ---------- Validation / summary ----------

function renderIssues(): void {
  $issues.innerHTML = '';
  if (!currentRoom) return;
  const issues = validateRoom(currentRoom);
  if (issues.length === 0) {
    const li = document.createElement('li');
    li.className = 'ok';
    li.textContent = 'No issues.';
    $issues.appendChild(li);
    return;
  }
  for (const issue of issues) {
    const li = document.createElement('li');
    li.className = issue.level;
    li.textContent = issue.message;
    $issues.appendChild(li);
  }
}

function renderSummary(): void {
  $summary.innerHTML = '';
  if (!currentRoom) return;
  const counts: Record<DoorSide, number> = { N: 0, S: 0, E: 0, W: 0 };
  for (const d of currentRoom.doorways) counts[d.side]++;

  let tileCount = 0;
  let blockedCount = 0;
  for (let y = 0; y < currentRoom.height; y++) {
    const trow = currentRoom.tiles[y]!;
    const wrow = currentRoom.walkable[y]!;
    for (let x = 0; x < currentRoom.width; x++) {
      if (trow[x] !== null) tileCount++;
      if (!wrow[x]) blockedCount++;
    }
  }

  const items = [
    `Interior: <b>${currentRoom.width} × ${currentRoom.height}</b>`,
    `Doorways: <b>${currentRoom.doorways.length}</b>`,
    `N: <b>${counts.N}</b> &middot; S: <b>${counts.S}</b>`,
    `E: <b>${counts.E}</b> &middot; W: <b>${counts.W}</b>`,
    `Tiles painted: <b>${tileCount}</b> / ${currentRoom.width * currentRoom.height}`,
    `Blocked cells: <b>${blockedCount}</b>`,
  ];
  for (const html of items) {
    const li = document.createElement('li');
    li.innerHTML = html;
    $summary.appendChild(li);
  }
}

// ---------- Meta inputs ----------

function applyDimsFromInputs(): void {
  if (!currentRoom) return;
  const parsedW = parseInt($roomW.value, 10);
  const parsedH = parseInt($roomH.value, 10);
  const newW = clampRoomDim(Number.isFinite(parsedW) ? parsedW : currentRoom.width);
  const newH = clampRoomDim(Number.isFinite(parsedH) ? parsedH : currentRoom.height);
  if (newW === currentRoom.width && newH === currentRoom.height) return;
  resizeRoom(currentRoom, newW, newH);
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

function commitDimsToInputs(): void {
  if (!currentRoom) return;
  $roomW.value = String(currentRoom.width);
  $roomH.value = String(currentRoom.height);
}

// ---------- Load / save / new / delete ----------

function loadRoomIntoUI(room: RoomTemplate): void {
  currentRoom = room;
  $roomId.value = room.id;
  commitDimsToInputs();
  renderRoomList();
  renderGrid();
  renderIssues();
  renderSummary();
  markClean();
}

async function loadRoom(id: string): Promise<void> {
  if (dirty && !confirm('Discard unsaved changes?')) return;
  try {
    const room = await fetchRoom(id);
    loadRoomIntoUI(room);
  } catch (e) {
    setStatus((e as Error).message, 'error');
  }
}

function promptForId(message: string, defaultValue = ''): string | null {
  const id = prompt(message, defaultValue)?.trim();
  if (!id) return null;
  if (!ID_PATTERN.test(id)) {
    alert('Invalid ID. Use lowercase letters, digits, hyphen, underscore (start with letter or digit).');
    return null;
  }
  if (roomList.includes(id)) {
    alert(`Room "${id}" already exists.`);
    return null;
  }
  return id;
}

function newRoom(): void {
  const id = promptForId('New room ID:');
  if (!id) return;
  loadRoomIntoUI(makeEmptyRoom(id));
  markDirty();
}

async function saveCurrent(): Promise<void> {
  if (!currentRoom) return;
  applyDimsFromInputs();
  commitDimsToInputs();
  const issues = validateRoom(currentRoom);
  const hasErrors = issues.some((i) => i.level === 'error');
  if (hasErrors && !confirm('Room has validation errors. Save anyway?')) return;
  try {
    await saveRoom(currentRoom);
    if (!roomList.includes(currentRoom.id)) {
      roomList = [...roomList, currentRoom.id].sort();
    }
    markClean();
  } catch (e) {
    setStatus((e as Error).message, 'error');
  }
}

function duplicateCurrent(): void {
  if (!currentRoom) return;
  const newId = promptForId('Duplicate as ID:', currentRoom.id + '-copy');
  if (!newId) return;
  const copy: RoomTemplate = {
    id: newId,
    width: currentRoom.width,
    height: currentRoom.height,
    tiles: currentRoom.tiles.map((row) => row.slice()),
    walkable: currentRoom.walkable.map((row) => row.slice()),
    doorways: currentRoom.doorways.map((d) => ({ ...d })),
  };
  loadRoomIntoUI(copy);
  markDirty();
}

async function deleteCurrent(): Promise<void> {
  if (!currentRoom) return;
  const id = currentRoom.id;
  if (!roomList.includes(id)) {
    currentRoom = null;
    clearWorkspace();
    setStatus('Discarded.', '');
    return;
  }
  if (!confirm(`Delete room "${id}"?`)) return;
  try {
    await deleteRoomOnServer(id);
    roomList = roomList.filter((r) => r !== id);
    currentRoom = null;
    if (roomList.length > 0) {
      await loadRoom(roomList[0]!);
    } else {
      clearWorkspace();
      setStatus('No rooms. Click + to create one.', '');
    }
  } catch (e) {
    setStatus((e as Error).message, 'error');
  }
}

function clearWorkspace(): void {
  $roomId.value = '';
  $roomW.value = '';
  $roomH.value = '';
  $grid.innerHTML = '';
  $issues.innerHTML = '';
  $summary.innerHTML = '';
  renderRoomList();
}

// ---------- Palette / selection ----------

function setSelectedTile(tileId: TileId): void {
  selectedTileId = tileId;
  if (tileId === null) {
    $selectedTile.classList.add('empty');
    $selectedTile.style.backgroundPosition = '';
    $selectedTile.title = 'No tile selected — paint = erase';
    $selectedTileId.textContent = 'none (eraser)';
  } else {
    $selectedTile.classList.remove('empty');
    const { x, y } = tilePixelOffset(tileId);
    $selectedTile.style.backgroundPosition = `-${x * 2.25}px -${y * 2.25}px`;
    const col = tileId % 49;
    const row = Math.floor(tileId / 49);
    $selectedTile.title = `Tile #${tileId} (col ${col}, row ${row})`;
    $selectedTileId.textContent = `#${tileId} (${col},${row})`;
  }
  for (const el of $palette.querySelectorAll('.ptile.selected')) {
    el.classList.remove('selected');
  }
  if (tileId !== null) {
    const el = $palette.children[tileId] as HTMLElement | undefined;
    el?.classList.add('selected');
  }
}

function buildPalette(): void {
  const frag = document.createDocumentFragment();
  for (let tileId = 0; tileId < TILE_COUNT; tileId++) {
    const tile = document.createElement('div');
    tile.className = 'ptile';
    const { x, y } = tilePixelOffset(tileId);
    // Palette tiles are 20px (CSS), source 16px → scale 1.25x.
    tile.style.backgroundPosition = `-${x * 1.25}px -${y * 1.25}px`;
    const col = tileId % 49;
    const row = Math.floor(tileId / 49);
    tile.title = `#${tileId} (${col},${row})`;
    const id = tileId;
    tile.onclick = () => setSelectedTile(id);
    frag.appendChild(tile);
  }
  $palette.appendChild(frag);
}

// ---------- Wire-up ----------

$btnNew.onclick = newRoom;
$btnSave.onclick = () => void saveCurrent();
$btnDuplicate.onclick = duplicateCurrent;
$btnDelete.onclick = () => void deleteCurrent();
$btnClearSelection.onclick = () => setSelectedTile(null);
$roomW.oninput = applyDimsFromInputs;
$roomH.oninput = applyDimsFromInputs;

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    void saveCurrent();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

buildPalette();
setSelectedTile(null);

// Suppress the entire grid's context menu so right-click handlers can take over.
$grid.addEventListener('contextmenu', (e) => e.preventDefault());

void (async () => {
  // Sanity: surface mis-typed env early.
  if (!isValidTileId(0)) {
    setStatus('Tileset metadata invalid — check src/core/tileset.ts.', 'error');
    return;
  }
  try {
    roomList = await fetchRoomList();
    renderRoomList();
    if (roomList.length > 0) {
      await loadRoom(roomList[0]!);
    } else {
      setStatus('No rooms yet. Click + to create one.', '');
    }
  } catch (e) {
    setStatus((e as Error).message, 'error');
  }
})();
