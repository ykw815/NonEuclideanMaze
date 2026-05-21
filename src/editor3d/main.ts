// 3D room editor. Live three.js preview for the placement view. Click-place /
// right-click-erase / R to rotate / T to cycle texture / V to toggle to a
// free-orbit preview. Saves RoomTemplate3D JSON to rooms3d/<id>.json via the
// dev API.

import type { DoorSide } from '../core/doorway';
import { entriesByKind, getEntry, MANIFESTS, type EntryKind, type KitId, type ManifestEntry } from '../core3d/manifest';
import {
  canPlaceModule,
  clampRoomDim3D,
  DEFAULT_ROOM_DIM_3D,
  makeEmptyRoom3D,
  removeModuleAt,
  removeTopWallAt,
  resizeRoom3D,
  validateRoom3D,
  type Kit3D,
  type RoomTemplate3D,
  type Rotation,
  type TexVariant,
} from '../core3d/roomTemplate3d';
import {
  deleteRoom3D,
  loadRoom3D,
  loadRoom3DList,
  saveRoom3D,
} from '../core3d/room3dLoader';
import { Preview3D, type CameraMode } from './preview3d';

// -----------------------------------------------------------------------------
// State
// -----------------------------------------------------------------------------

interface EditorState {
  currentRoom: RoomTemplate3D | null;
  roomList: string[];
  dirty: boolean;
  selectedEntry: ManifestEntry | null;
  rotation: Rotation;
  tex: TexVariant;
  selectedDecoIdx: number | null;
  paletteTab: EntryKind;
  paletteKitFilter: 'auto' | KitId;
}

const state: EditorState = {
  currentRoom: null,
  roomList: [],
  dirty: false,
  selectedEntry: null,
  rotation: 0,
  tex: 0,
  selectedDecoIdx: null,
  paletteTab: 'module',
  paletteKitFilter: 'auto',
};

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CELL = 4;
const ROT_LABELS: readonly string[] = ['0° (N)', '90° (E)', '180° (S)', '270° (W)'];

// -----------------------------------------------------------------------------
// DOM
// -----------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const $roomList = $<HTMLUListElement>('room-list');
const $btnNew = $<HTMLButtonElement>('btn-new');
const $btnSave = $<HTMLButtonElement>('btn-save');
const $btnDuplicate = $<HTMLButtonElement>('btn-duplicate');
const $btnDelete = $<HTMLButtonElement>('btn-delete');
const $btnView = $<HTMLButtonElement>('btn-view');
const $btnClearSelection = $<HTMLButtonElement>('btn-clear-selection');
const $roomId = $<HTMLInputElement>('room-id');
const $roomKit = $<HTMLSelectElement>('room-kit');
const $roomW = $<HTMLInputElement>('room-w');
const $roomH = $<HTMLInputElement>('room-h');
const $status = $<HTMLSpanElement>('status');
const $issues = $<HTMLUListElement>('issues');
const $summary = $<HTMLUListElement>('summary');
const $palette = $<HTMLDivElement>('palette');
const $paletteKitFilter = $<HTMLSelectElement>('palette-kit-filter');
const $selectedEntryThumb = $<HTMLDivElement>('selected-entry');
const $selectedInfo = $<HTMLSpanElement>('selected-info');
const $rotIndicator = $<HTMLSpanElement>('rotation-indicator');
const $texIndicator = $<HTMLSpanElement>('tex-indicator');
const $canvas = $<HTMLCanvasElement>('canvas');
const $decoPanel = $<HTMLDivElement>('deco-panel');
const $decoOx = $<HTMLInputElement>('deco-ox');
const $decoOy = $<HTMLInputElement>('deco-oy');
const $decoH = $<HTMLInputElement>('deco-h');
const $decoRot = $<HTMLSelectElement>('deco-rot');
const $decoDelete = $<HTMLButtonElement>('deco-delete');

// -----------------------------------------------------------------------------
// Preview3D
// -----------------------------------------------------------------------------

const preview = new Preview3D($canvas, {
  onAssetLoaded: () => {
    // GLB / texture finished loading; rebuild so placeholders get replaced.
    preview.setRoom(state.currentRoom);
    pushHover();
  },
});

function resizeCanvas(): void {
  const wrap = $canvas.parentElement!;
  const w = Math.max(64, wrap.clientWidth - 24);
  const h = Math.max(64, wrap.clientHeight - 24);
  $canvas.style.width = `${w}px`;
  $canvas.style.height = `${h}px`;
  preview.resize(w, h);
}

window.addEventListener('resize', () => resizeCanvas());

// -----------------------------------------------------------------------------
// Status / dirty
// -----------------------------------------------------------------------------

function setStatus(text: string, kind: 'ok' | 'dirty' | 'error' | '' = ''): void {
  $status.textContent = text;
  $status.className = kind;
}

function markDirty(): void {
  state.dirty = true;
  setStatus('Unsaved changes', 'dirty');
  renderAll();
}

function markClean(): void {
  state.dirty = false;
  setStatus('Saved', 'ok');
  renderRoomList();
}

// -----------------------------------------------------------------------------
// Room list / load / save / delete / duplicate
// -----------------------------------------------------------------------------

function renderRoomList(): void {
  $roomList.innerHTML = '';
  for (const id of state.roomList) {
    const li = document.createElement('li');
    li.textContent = id;
    if (state.currentRoom?.id === id) {
      li.classList.add('active');
      if (state.dirty) li.classList.add('dirty');
    }
    li.onclick = () => void openRoom(id);
    $roomList.appendChild(li);
  }
}

async function refreshRoomList(): Promise<void> {
  state.roomList = await loadRoom3DList();
  renderRoomList();
}

async function openRoom(id: string): Promise<void> {
  if (state.dirty && !confirm('Discard unsaved changes?')) return;
  try {
    const room = await loadRoom3D(id);
    state.currentRoom = room;
    state.dirty = false;
    state.selectedDecoIdx = null;
    hideDecoPanel();
    syncRoomChrome();
    setStatus('Loaded', 'ok');
    renderAll();
  } catch (err) {
    setStatus(`Load failed: ${(err as Error).message}`, 'error');
  }
}

function syncRoomChrome(): void {
  const r = state.currentRoom;
  if (!r) {
    $roomId.value = '';
    $roomW.value = String(DEFAULT_ROOM_DIM_3D);
    $roomH.value = String(DEFAULT_ROOM_DIM_3D);
    $roomKit.value = 'dungeon';
    return;
  }
  $roomId.value = r.id;
  $roomW.value = String(r.width);
  $roomH.value = String(r.height);
  $roomKit.value = r.kit;
}

function newRoom(): void {
  if (state.dirty && !confirm('Discard unsaved changes?')) return;
  let id = prompt('New room id (lowercase letters, numbers, _ and -):', '');
  if (id == null) return;
  id = id.trim();
  if (!ID_PATTERN.test(id)) { alert('Invalid id'); return; }
  if (state.roomList.includes(id)) { alert('Room id already exists'); return; }
  state.currentRoom = makeEmptyRoom3D(id);
  state.selectedDecoIdx = null;
  hideDecoPanel();
  syncRoomChrome();
  markDirty();
}

async function save(): Promise<void> {
  const r = state.currentRoom;
  if (!r) return;
  const issues = validateRoom3D(r);
  const errors = issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    setStatus(`Has errors: ${errors[0]!.message}`, 'error');
    return;
  }
  try {
    await saveRoom3D(r);
    if (!state.roomList.includes(r.id)) state.roomList.push(r.id);
    state.roomList.sort();
    markClean();
    renderRoomList();
  } catch (err) {
    setStatus(`Save failed: ${(err as Error).message}`, 'error');
  }
}

async function duplicate(): Promise<void> {
  const r = state.currentRoom;
  if (!r) return;
  if (state.dirty && !confirm('Discard unsaved changes to current room?')) return;
  let id = prompt('Duplicate as:', r.id + '-copy');
  if (id == null) return;
  id = id.trim();
  if (!ID_PATTERN.test(id)) { alert('Invalid id'); return; }
  if (state.roomList.includes(id)) { alert('Already exists'); return; }
  state.currentRoom = { ...structuredClone(r), id };
  state.selectedDecoIdx = null;
  hideDecoPanel();
  syncRoomChrome();
  markDirty();
}

async function del(): Promise<void> {
  const r = state.currentRoom;
  if (!r) return;
  if (!confirm(`Delete room "${r.id}"?`)) return;
  try {
    await deleteRoom3D(r.id);
    state.roomList = state.roomList.filter((x) => x !== r.id);
    state.currentRoom = null;
    state.selectedDecoIdx = null;
    hideDecoPanel();
    syncRoomChrome();
    renderAll();
    setStatus('Deleted', 'ok');
  } catch (err) {
    setStatus(`Delete failed: ${(err as Error).message}`, 'error');
  }
}

function applyDimChange(): void {
  const r = state.currentRoom;
  if (!r) return;
  const w = clampRoomDim3D(parseInt($roomW.value, 10) || r.width);
  const h = clampRoomDim3D(parseInt($roomH.value, 10) || r.height);
  if (w === r.width && h === r.height) return;
  resizeRoom3D(r, w, h);
  state.selectedDecoIdx = null;
  hideDecoPanel();
  syncRoomChrome();
  markDirty();
}

function applyKitChange(): void {
  const r = state.currentRoom;
  if (!r) return;
  const kit = $roomKit.value as Kit3D;
  if (r.kit === kit) return;
  r.kit = kit;
  markDirty();
}

// -----------------------------------------------------------------------------
// Palette
// -----------------------------------------------------------------------------

function paletteEntries(): ManifestEntry[] {
  const r = state.currentRoom;
  const tab = state.paletteTab;
  const filter = state.paletteKitFilter;

  if (tab === 'deco') {
    const result: ManifestEntry[] = [];
    if (filter === 'auto') {
      if (r) result.push(...entriesByKind(r.kit, 'deco'));
      result.push(...entriesByKind('furniture', 'deco'));
    } else {
      result.push(...entriesByKind(filter, 'deco'));
    }
    return result;
  }

  const kit: KitId = filter !== 'auto' ? filter : r ? r.kit : 'dungeon';
  if (kit === 'furniture') return [];
  return entriesByKind(kit, tab);
}

function renderPalette(): void {
  $palette.innerHTML = '';
  for (const e of paletteEntries()) {
    const chip = document.createElement('div');
    chip.className = 'pchip';
    if (state.selectedEntry?.id === e.id) chip.classList.add('selected');
    chip.title = `${e.id}\n${e.sizeMeters.map((v) => v.toFixed(2)).join(' × ')} m`;
    if (e.preview) {
      const img = document.createElement('img');
      img.src = e.preview;
      img.loading = 'lazy';
      chip.appendChild(img);
    } else {
      chip.appendChild(document.createElement('div'));
    }
    if (e.kind === 'module' && e.footprintCells) {
      const fp = document.createElement('div');
      fp.className = 'fp';
      fp.textContent = `${e.footprintCells[0]}×${e.footprintCells[1]}`;
      chip.appendChild(fp);
    }
    const nm = document.createElement('div');
    nm.className = 'name';
    nm.textContent = e.name;
    chip.appendChild(nm);
    chip.onclick = () => selectEntry(e);
    $palette.appendChild(chip);
  }
}

function selectEntry(e: ManifestEntry | null): void {
  state.selectedEntry = e;
  if (e?.preview) {
    $selectedEntryThumb.style.backgroundImage = `url("${e.preview}")`;
    $selectedEntryThumb.classList.remove('empty');
  } else {
    $selectedEntryThumb.style.backgroundImage = '';
    $selectedEntryThumb.classList.add('empty');
  }
  $selectedInfo.textContent = e ? `${e.id} (${e.kind})` : 'none';
  renderPalette();
  pushHover();
}

function setRotation(r: Rotation): void {
  state.rotation = r;
  $rotIndicator.textContent = ROT_LABELS[r]!;
  pushHover();
}

function setTex(t: TexVariant): void {
  state.tex = t;
  const labels = ['0 colormap', '1 variation-a', '2 variation-b'];
  $texIndicator.textContent = labels[t]!;
}

// -----------------------------------------------------------------------------
// Hit testing — convert canvas pointer → cell zone (top-down only)
// -----------------------------------------------------------------------------

type CellHit =
  | { zone: 'interior'; cx: number; cy: number; ox: number; oy: number; worldX: number; worldZ: number }
  | { zone: 'chrome'; side: DoorSide; pos: number }
  | { zone: 'outside' };

function canvasToHit(canvasX: number, canvasY: number): CellHit {
  const r = state.currentRoom;
  if (!r) return { zone: 'outside' };
  const world = preview.canvasToWorld(canvasX, canvasY);
  if (!world) return { zone: 'outside' };

  const cellXf = world.x / CELL;
  const cellYf = world.z / CELL;
  const cellX = Math.floor(cellXf);
  const cellY = Math.floor(cellYf);

  // Interior?
  if (cellX >= 0 && cellX < r.width && cellY >= 0 && cellY < r.height) {
    const ox = world.x - (cellX * CELL + CELL / 2);
    const oy = world.z - (cellY * CELL + CELL / 2);
    return { zone: 'interior', cx: cellX, cy: cellY, ox, oy, worldX: world.x, worldZ: world.z };
  }

  // Chrome (within 1 cell ring around the interior)?
  if (cellX === -1 && cellY >= 0 && cellY < r.height) return { zone: 'chrome', side: 'W', pos: cellY };
  if (cellX === r.width && cellY >= 0 && cellY < r.height) return { zone: 'chrome', side: 'E', pos: cellY };
  if (cellY === -1 && cellX >= 0 && cellX < r.width) return { zone: 'chrome', side: 'N', pos: cellX };
  if (cellY === r.height && cellX >= 0 && cellX < r.width) return { zone: 'chrome', side: 'S', pos: cellX };

  return { zone: 'outside' };
}

// -----------------------------------------------------------------------------
// Placement actions
// -----------------------------------------------------------------------------

function placeModule(cx: number, cy: number): void {
  const r = state.currentRoom;
  const e = state.selectedEntry;
  if (!r || !e || e.kind !== 'module' || !e.footprintCells) return;
  if (!canPlaceModule(r, cx, cy, e.footprintCells, state.rotation)) return;
  const stack = r.cells[cy]?.[cx];
  if (!stack) return;
  stack.push({ entryId: e.id, rotation: state.rotation, tex: state.tex });
  markDirty();
}

function placeWall(cx: number, cy: number): void {
  const r = state.currentRoom;
  const e = state.selectedEntry;
  if (!r || !e || e.kind !== 'wall') return;
  const stack = r.cells[cy]?.[cx];
  if (!stack) return;
  for (let i = stack.length - 1; i >= 0; i--) {
    const ex = getEntry(stack[i]!.entryId);
    if (ex?.kind === 'wall' && stack[i]!.rotation === state.rotation) stack.splice(i, 1);
  }
  stack.push({ entryId: e.id, rotation: state.rotation, tex: state.tex });
  markDirty();
}

function placeDeco(cx: number, cy: number, ox: number, oy: number): void {
  const r = state.currentRoom;
  const e = state.selectedEntry;
  if (!r || !e || e.kind !== 'deco') return;
  r.decos.push({
    entryId: e.id,
    cellX: cx,
    cellY: cy,
    ox,
    oy,
    height: e.defaultHeight ?? 0,
    rotation: state.rotation,
  });
  state.selectedDecoIdx = r.decos.length - 1;
  showDecoPanel(state.selectedDecoIdx);
  markDirty();
}

function eraseAt(cx: number, cy: number, ox: number, oy: number): void {
  const r = state.currentRoom;
  if (!r) return;
  const idx = pickDeco(cx, cy, ox, oy);
  if (idx >= 0) {
    r.decos.splice(idx, 1);
    if (state.selectedDecoIdx === idx) hideDecoPanel();
    else if (state.selectedDecoIdx != null && idx < state.selectedDecoIdx) state.selectedDecoIdx--;
    markDirty();
    return;
  }
  if (removeTopWallAt(r, cx, cy)) { markDirty(); return; }
  removeModuleAt(r, cx, cy);
  markDirty();
}

// AABB hit-test against deco bboxes; delegated to preview so the rotation +
// furniture-scale logic stays in one place.
function pickDeco(cx: number, cy: number, ox: number, oy: number): number {
  const worldX = cx * CELL + CELL / 2 + ox;
  const worldZ = cy * CELL + CELL / 2 + oy;
  return preview.pickDecoAt(worldX, worldZ);
}

function toggleDoorway(side: DoorSide, pos: number): void {
  const r = state.currentRoom;
  if (!r) return;
  const wallLen = side === 'N' || side === 'S' ? r.width : r.height;
  if (pos < 0 || pos >= wallLen) return;
  const existing = r.doorways.findIndex((d) => d.side === side && pos >= d.position && pos < d.position + d.width);
  if (existing >= 0) {
    r.doorways.splice(existing, 1);
  } else {
    const id = `d${r.doorways.length}-${side}-${pos}`;
    r.doorways.push({ id, side, position: pos, width: 1 });
  }
  markDirty();
}

// -----------------------------------------------------------------------------
// Deco panel
// -----------------------------------------------------------------------------

function showDecoPanel(idx: number): void {
  const r = state.currentRoom;
  if (!r) return;
  const d = r.decos[idx];
  if (!d) return;
  state.selectedDecoIdx = idx;
  $decoOx.value = d.ox.toFixed(2);
  $decoOy.value = d.oy.toFixed(2);
  $decoH.value = d.height.toFixed(2);
  $decoRot.value = String(d.rotation);
  $decoPanel.classList.remove('hidden');
  preview.setSelectedDeco(idx);
}

function hideDecoPanel(): void {
  state.selectedDecoIdx = null;
  $decoPanel.classList.add('hidden');
  preview.setSelectedDeco(null);
}

function applyDecoEdit(): void {
  const r = state.currentRoom;
  if (!r || state.selectedDecoIdx == null) return;
  const d = r.decos[state.selectedDecoIdx];
  if (!d) return;
  d.ox = parseFloat($decoOx.value) || 0;
  d.oy = parseFloat($decoOy.value) || 0;
  d.height = parseFloat($decoH.value) || 0;
  d.rotation = (parseInt($decoRot.value, 10) as Rotation) || 0;
  markDirty();
}

function deleteSelectedDeco(): void {
  const r = state.currentRoom;
  if (!r || state.selectedDecoIdx == null) return;
  r.decos.splice(state.selectedDecoIdx, 1);
  hideDecoPanel();
  markDirty();
}

// -----------------------------------------------------------------------------
// Hover
// -----------------------------------------------------------------------------

let lastHover: { canvasX: number; canvasY: number } | null = null;

function pushHover(): void {
  if (preview.getMode() !== 'top' || !lastHover || !state.selectedEntry) {
    preview.setHover(null);
    return;
  }
  const r = state.currentRoom;
  if (!r) { preview.setHover(null); return; }
  const world = preview.canvasToWorld(lastHover.canvasX, lastHover.canvasY);
  if (!world) { preview.setHover(null); return; }
  const e = state.selectedEntry;
  let valid: boolean | undefined;
  if (e.kind === 'module' && e.footprintCells) {
    const cx = Math.floor(world.x / CELL);
    const cy = Math.floor(world.z / CELL);
    valid = canPlaceModule(r, cx, cy, e.footprintCells, state.rotation);
  }
  preview.setHover({ worldX: world.x, worldZ: world.z, selected: e, rotation: state.rotation, valid });
}

// Track which deco is under the cursor so its bbox lights up. Runs whether
// or not a palette entry is selected — the highlight is purely a navigation
// affordance.
function pushDecoHover(): void {
  if (preview.getMode() !== 'top' || !lastHover) { preview.setHoveredDeco(null); return; }
  const world = preview.canvasToWorld(lastHover.canvasX, lastHover.canvasY);
  if (!world) { preview.setHoveredDeco(null); return; }
  const idx = preview.pickDecoAt(world.x, world.z);
  preview.setHoveredDeco(idx >= 0 ? idx : null);
}

// -----------------------------------------------------------------------------
// Mouse handlers
// -----------------------------------------------------------------------------

function eventCanvasXY(ev: MouseEvent): { x: number; y: number } {
  const rect = $canvas.getBoundingClientRect();
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

$canvas.addEventListener('mousemove', (ev) => {
  const { x, y } = eventCanvasXY(ev);
  lastHover = { canvasX: x, canvasY: y };
  pushHover();
  pushDecoHover();
});
$canvas.addEventListener('mouseleave', () => {
  lastHover = null;
  preview.setHover(null);
  preview.setHoveredDeco(null);
});
$canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

$canvas.addEventListener('mousedown', (ev) => {
  if (preview.getMode() !== 'top') return; // orbit mode = preview only
  const r = state.currentRoom;
  if (!r) return;
  const { x, y } = eventCanvasXY(ev);
  const hit = canvasToHit(x, y);

  if (ev.button === 2) {
    if (hit.zone === 'interior') eraseAt(hit.cx, hit.cy, hit.ox, hit.oy);
    return;
  }

  if (hit.zone === 'chrome') { toggleDoorway(hit.side, hit.pos); return; }
  if (hit.zone !== 'interior') return;

  // Click on existing deco → select it.
  const idx = pickDeco(hit.cx, hit.cy, hit.ox, hit.oy);
  if (idx >= 0) { showDecoPanel(idx); return; }

  const e = state.selectedEntry;
  if (!e) return;
  if (e.kind === 'module') placeModule(hit.cx, hit.cy);
  else if (e.kind === 'wall') placeWall(hit.cx, hit.cy);
  else if (e.kind === 'deco') placeDeco(hit.cx, hit.cy, hit.ox, hit.oy);
});

// -----------------------------------------------------------------------------
// View mode toggle
// -----------------------------------------------------------------------------

function toggleView(): void {
  const next: CameraMode = preview.getMode() === 'top' ? 'orbit' : 'top';
  preview.setMode(next);
  $btnView.textContent = `View: ${next}`;
  pushHover();
}

// -----------------------------------------------------------------------------
// Keyboard
// -----------------------------------------------------------------------------

document.addEventListener('keydown', (ev) => {
  const tgt = ev.target as HTMLElement | null;
  if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA')) return;

  if (ev.key === 's' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    void save();
    return;
  }
  if (ev.key === 'r' || ev.key === 'R') {
    setRotation(((state.rotation + 1) % 4) as Rotation);
    return;
  }
  if (ev.key === 't' || ev.key === 'T') {
    setTex(((state.tex + 1) % 3) as TexVariant);
    return;
  }
  if (ev.key === 'v' || ev.key === 'V') {
    toggleView();
    return;
  }
  if (ev.key === 'Escape') {
    selectEntry(null);
    hideDecoPanel();
  }
});

// -----------------------------------------------------------------------------
// Validation / summary
// -----------------------------------------------------------------------------

function renderValidation(): void {
  const r = state.currentRoom;
  $issues.innerHTML = '';
  $summary.innerHTML = '';
  if (!r) return;

  const issues = validateRoom3D(r);
  if (issues.length === 0) {
    const li = document.createElement('li');
    li.className = 'ok';
    li.textContent = 'OK';
    $issues.appendChild(li);
  } else {
    for (const i of issues) {
      const li = document.createElement('li');
      li.className = i.level;
      li.textContent = i.message;
      $issues.appendChild(li);
    }
  }

  const moduleCount = r.cells.flat().reduce(
    (n, s) => n + s.filter((p) => getEntry(p.entryId)?.kind === 'module').length, 0);
  const wallCount = r.cells.flat().reduce(
    (n, s) => n + s.filter((p) => getEntry(p.entryId)?.kind === 'wall').length, 0);
  const items: [string, string][] = [
    ['ID', r.id],
    ['Kit', r.kit],
    ['Size', `${r.width} × ${r.height} cells (${r.width * CELL} × ${r.height * CELL} m)`],
    ['Modules', String(moduleCount)],
    ['Walls', String(wallCount)],
    ['Decos', String(r.decos.length)],
    ['Doorways', String(r.doorways.length)],
  ];
  for (const [k, v] of items) {
    const li = document.createElement('li');
    li.innerHTML = `<b>${k}</b>: ${v}`;
    $summary.appendChild(li);
  }
}

// -----------------------------------------------------------------------------
// Top-level render
// -----------------------------------------------------------------------------

function renderAll(): void {
  preview.setRoom(state.currentRoom);
  renderValidation();
  renderPalette();
  renderRoomList();
  pushHover();
}

// -----------------------------------------------------------------------------
// Wire DOM
// -----------------------------------------------------------------------------

$btnNew.onclick = () => newRoom();
$btnSave.onclick = () => void save();
$btnDuplicate.onclick = () => void duplicate();
$btnDelete.onclick = () => void del();
$btnView.onclick = () => toggleView();
$btnClearSelection.onclick = () => selectEntry(null);
$roomW.onchange = () => applyDimChange();
$roomH.onchange = () => applyDimChange();
$roomKit.onchange = () => applyKitChange();
$paletteKitFilter.onchange = () => {
  state.paletteKitFilter = $paletteKitFilter.value as EditorState['paletteKitFilter'];
  renderPalette();
};
for (const el of document.querySelectorAll<HTMLButtonElement>('.tabs .tab')) {
  el.onclick = () => {
    document.querySelectorAll<HTMLButtonElement>('.tabs .tab').forEach((b) => b.classList.remove('active'));
    el.classList.add('active');
    state.paletteTab = el.dataset.tab as EntryKind;
    renderPalette();
  };
}
$decoOx.oninput = () => applyDecoEdit();
$decoOy.oninput = () => applyDecoEdit();
$decoH.oninput = () => applyDecoEdit();
$decoRot.onchange = () => applyDecoEdit();
$decoDelete.onclick = () => deleteSelectedDeco();

// -----------------------------------------------------------------------------
// Boot
// -----------------------------------------------------------------------------

async function boot(): Promise<void> {
  setStatus('Loading…');
  setRotation(0);
  setTex(0);
  resizeCanvas();
  try {
    await refreshRoomList();
  } catch (err) {
    setStatus(`Could not list rooms: ${(err as Error).message}`, 'error');
  }
  setStatus(state.roomList.length === 0 ? 'No 3D rooms yet — click + to create one.' : 'Ready');
  console.info('[editor3d] manifests:', Object.keys(MANIFESTS).map((k) => `${k}=${MANIFESTS[k as KitId].entries.length}`).join(', '));
  syncRoomChrome();
  renderAll();
  // After first paint, the canvas-wrap finally has its real size; resize again.
  requestAnimationFrame(() => resizeCanvas());
}

void boot();
