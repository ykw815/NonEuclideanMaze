import type { DoorSide, DoorwayDef } from '../core/doorway';
import type { RoomTemplate } from '../core/roomTemplate';
import { clampRoomDim, clipDecorationsToRoom, makeEmptyRoom, normalizeRoom, validateRoom } from '../core/roomTemplate';
import { isInteriorCell } from '../core/decoration';
import { TILE_COUNT, TILESET_URL, isValidTileId, tilePixelOffset } from '../core/tileset';

type Tool = 'place' | 'erase';

let currentRoom: RoomTemplate | null = null;
let roomList: string[] = [];
let dirty = false;
let currentTool: Tool = 'place';
let selectedTileId: number | null = null;

const $roomList = document.getElementById('room-list') as HTMLUListElement;
const $btnNew = document.getElementById('btn-new') as HTMLButtonElement;
const $btnSave = document.getElementById('btn-save') as HTMLButtonElement;
const $btnDelete = document.getElementById('btn-delete') as HTMLButtonElement;
const $btnDuplicate = document.getElementById('btn-duplicate') as HTMLButtonElement;
const $roomId = document.getElementById('room-id') as HTMLInputElement;
const $roomName = document.getElementById('room-name') as HTMLInputElement;
const $roomW = document.getElementById('room-w') as HTMLInputElement;
const $roomH = document.getElementById('room-h') as HTMLInputElement;
const $grid = document.getElementById('grid') as HTMLDivElement;
const $status = document.getElementById('status') as HTMLSpanElement;
const $issues = document.getElementById('issues') as HTMLUListElement;
const $summary = document.getElementById('summary') as HTMLUListElement;
const $palette = document.getElementById('palette') as HTMLDivElement;
const $selectedTile = document.getElementById('selected-tile') as HTMLDivElement;
const $selectedTileId = document.getElementById('selected-tile-id') as HTMLSpanElement;
const $toolButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tool-btn'));

document.documentElement.style.setProperty('--tileset-url', `url("${TILESET_URL}")`);

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

async function fetchRoomList(): Promise<string[]> {
  const res = await fetch('/api/rooms');
  if (!res.ok) throw new Error('Failed to list rooms');
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

async function fetchRoom(id: string): Promise<RoomTemplate> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`Failed to load room ${id}`);
  const raw = (await res.json()) as Partial<RoomTemplate> & { id: string };
  return normalizeRoom(raw);
}

async function saveRoom(room: RoomTemplate): Promise<void> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(room.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(room),
  });
  if (!res.ok) throw new Error(await res.text());
}

async function deleteRoomOnServer(id: string): Promise<void> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}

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

function renderRoomList(): void {
  $roomList.innerHTML = '';
  for (const id of roomList) {
    const li = document.createElement('li');
    li.textContent = id;
    if (currentRoom?.id === id) {
      li.classList.add('active');
      if (dirty) li.classList.add('dirty');
    }
    li.onclick = () => loadRoom(id);
    $roomList.appendChild(li);
  }
  if (currentRoom && !roomList.includes(currentRoom.id)) {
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

function isCorner(x: number, y: number, w: number, h: number): boolean {
  return (x === 0 || x === w - 1) && (y === 0 || y === h - 1);
}

function isPerimeter(x: number, y: number, w: number, h: number): boolean {
  return x === 0 || x === w - 1 || y === 0 || y === h - 1;
}

function sideForPerimeter(x: number, y: number, w: number, h: number): DoorSide | null {
  if (y === 0) return 'N';
  if (y === h - 1) return 'S';
  if (x === 0) return 'W';
  if (x === w - 1) return 'E';
  return null;
}

function positionForPerimeter(x: number, y: number, side: DoorSide): number {
  return (side === 'N' || side === 'S') ? x : y;
}

function findDoorwayCovering(room: RoomTemplate, side: DoorSide, position: number): DoorwayDef | null {
  for (const d of room.doorways) {
    if (d.side !== side) continue;
    if (position >= d.position && position < d.position + d.width) return d;
  }
  return null;
}

function makeDoorwayId(side: DoorSide, position: number): string {
  return `${side.toLowerCase()}${position}`;
}

function toggleDoorwayAt(x: number, y: number): void {
  if (!currentRoom) return;
  const { width, height } = currentRoom;
  if (isCorner(x, y, width, height)) return;
  if (!isPerimeter(x, y, width, height)) return;
  const side = sideForPerimeter(x, y, width, height);
  if (!side) return;
  const position = positionForPerimeter(x, y, side);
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

function renderGrid(): void {
  $grid.innerHTML = '';
  if (!currentRoom) return;
  const { width, height, doorways, decorations } = currentRoom;
  $grid.style.gridTemplateColumns = `repeat(${width}, 36px)`;

  const doorAt = new Set<string>();
  for (const d of doorways) {
    for (let i = 0; i < d.width; i++) {
      doorAt.add(`${d.side}:${d.position + i}`);
    }
  }

  const decorationAt = new Map<string, number>();
  for (const d of decorations) {
    decorationAt.set(`${d.x},${d.y}`, d.tileId);
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      const corner = isCorner(x, y, width, height);
      const perim = isPerimeter(x, y, width, height);
      if (corner) {
        cell.classList.add('corner');
      } else if (perim) {
        const side = sideForPerimeter(x, y, width, height)!;
        const pos = positionForPerimeter(x, y, side);
        if (doorAt.has(`${side}:${pos}`)) {
          cell.classList.add('door');
          cell.textContent = side;
        } else {
          cell.classList.add('wall');
        }
        const cx = x;
        const cy = y;
        cell.onclick = () => toggleDoorwayAt(cx, cy);
      } else {
        cell.classList.add('interior');
        cell.classList.add(`tool-${currentTool}`);
        const tileId = decorationAt.get(`${x},${y}`);
        if (tileId !== undefined) {
          cell.classList.add('decorated');
          const { x: px, y: py } = tilePixelOffset(tileId);
          // The CSS background-size scales the source 16px tiles to 36px (×2.25).
          cell.style.backgroundPosition = `-${px * 2.25}px -${py * 2.25}px`;
        }
        const cx = x;
        const cy = y;
        cell.onclick = () => handleInteriorClick(cx, cy);
      }
      $grid.appendChild(cell);
    }
  }
}

function handleInteriorClick(x: number, y: number): void {
  if (!currentRoom) return;
  if (!isInteriorCell(x, y, currentRoom.width, currentRoom.height)) return;
  if (currentTool === 'place') {
    if (selectedTileId === null) {
      setStatus('Select a tile from the palette first.', 'error');
      return;
    }
    placeDecoration(x, y, selectedTileId);
  } else {
    removeDecoration(x, y);
  }
}

function placeDecoration(x: number, y: number, tileId: number): void {
  if (!currentRoom) return;
  if (!isValidTileId(tileId)) return;
  currentRoom.decorations = currentRoom.decorations.filter((d) => !(d.x === x && d.y === y));
  currentRoom.decorations.push({ x, y, tileId });
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

function removeDecoration(x: number, y: number): void {
  if (!currentRoom) return;
  const before = currentRoom.decorations.length;
  currentRoom.decorations = currentRoom.decorations.filter((d) => !(d.x === x && d.y === y));
  if (currentRoom.decorations.length === before) return;
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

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
  const items = [
    `Size: <b>${currentRoom.width} × ${currentRoom.height}</b>`,
    `Doorways: <b>${currentRoom.doorways.length}</b>`,
    `N: <b>${counts.N}</b> &middot; S: <b>${counts.S}</b>`,
    `E: <b>${counts.E}</b> &middot; W: <b>${counts.W}</b>`,
    `Decorations: <b>${currentRoom.decorations.length}</b>`,
  ];
  for (const html of items) {
    const li = document.createElement('li');
    li.innerHTML = html;
    $summary.appendChild(li);
  }
}

function applyMetaToRoom(): void {
  if (!currentRoom) return;
  const newName = $roomName.value;
  const parsedW = parseInt($roomW.value, 10);
  const parsedH = parseInt($roomH.value, 10);
  const newW = clampRoomDim(Number.isFinite(parsedW) ? parsedW : currentRoom.width);
  const newH = clampRoomDim(Number.isFinite(parsedH) ? parsedH : currentRoom.height);

  const changed = currentRoom.name !== newName || currentRoom.width !== newW || currentRoom.height !== newH;
  if (!changed) return;

  currentRoom.name = newName;
  if (currentRoom.width !== newW || currentRoom.height !== newH) {
    currentRoom.width = newW;
    currentRoom.height = newH;
    currentRoom.doorways = currentRoom.doorways
      .filter((d) => {
        const wallLen = d.side === 'N' || d.side === 'S' ? newW : newH;
        return d.position >= 1 && d.position + d.width <= wallLen - 1;
      })
      .map((d) => ({ ...d, id: makeDoorwayId(d.side, d.position) }));
    clipDecorationsToRoom(currentRoom);
  }
  markDirty();
  renderGrid();
  renderIssues();
  renderSummary();
}

function commitDimsFromInputs(): void {
  if (!currentRoom) return;
  $roomW.value = String(currentRoom.width);
  $roomH.value = String(currentRoom.height);
}

function loadRoomIntoUI(room: RoomTemplate): void {
  currentRoom = room;
  $roomId.value = room.id;
  $roomName.value = room.name;
  $roomW.value = String(room.width);
  $roomH.value = String(room.height);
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
  const room = makeEmptyRoom(id, id);
  loadRoomIntoUI(room);
  markDirty();
}

async function saveCurrent(): Promise<void> {
  if (!currentRoom) return;
  applyMetaToRoom();
  commitDimsFromInputs();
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
    ...currentRoom,
    id: newId,
    name: currentRoom.name + ' (copy)',
    doorways: currentRoom.doorways.map((d) => ({ ...d })),
    decorations: currentRoom.decorations.map((d) => ({ ...d })),
  };
  loadRoomIntoUI(copy);
  markDirty();
}

async function deleteCurrent(): Promise<void> {
  if (!currentRoom) return;
  const id = currentRoom.id;
  if (!roomList.includes(id)) {
    currentRoom = null;
    $roomId.value = '';
    $roomName.value = '';
    $grid.innerHTML = '';
    $issues.innerHTML = '';
    $summary.innerHTML = '';
    renderRoomList();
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
      $roomId.value = '';
      $roomName.value = '';
      $grid.innerHTML = '';
      $issues.innerHTML = '';
      $summary.innerHTML = '';
      renderRoomList();
      setStatus('No rooms. Click + to create one.', '');
    }
  } catch (e) {
    setStatus((e as Error).message, 'error');
  }
}

function setTool(tool: Tool): void {
  currentTool = tool;
  for (const btn of $toolButtons) {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  }
  if (currentRoom) renderGrid();
}

function setSelectedTile(tileId: number | null): void {
  selectedTileId = tileId;
  if (tileId === null) {
    $selectedTile.classList.add('empty');
    $selectedTile.style.backgroundPosition = '';
    $selectedTile.title = 'No tile selected';
    $selectedTileId.textContent = 'none';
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
    tile.onclick = () => {
      setSelectedTile(id);
      if (currentTool !== 'place') setTool('place');
    };
    frag.appendChild(tile);
  }
  $palette.appendChild(frag);
}

$btnNew.onclick = newRoom;
$btnSave.onclick = () => void saveCurrent();
$btnDuplicate.onclick = duplicateCurrent;
$btnDelete.onclick = () => void deleteCurrent();
$roomName.oninput = applyMetaToRoom;
$roomW.oninput = applyMetaToRoom;
$roomH.oninput = applyMetaToRoom;
for (const btn of $toolButtons) {
  btn.onclick = () => setTool(btn.dataset.tool as Tool);
}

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

(async () => {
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
