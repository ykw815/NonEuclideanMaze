// 3D room editor. Top-down placement view for modules, walls, and decos with
// 90° rotation, texture-variant cycling, and perimeter-doorway clicks. Saves
// RoomTemplate3D JSON to rooms3d/<id>.json via the dev API.

import type { DoorSide, DoorwayDef } from '../core/doorway';
import { entriesByKind, getEntry, MANIFESTS, type EntryKind, type KitId, type ManifestEntry } from '../core3d/manifest';
import {
  buildOccupancyMask,
  canPlaceModule,
  clampRoomDim3D,
  DEFAULT_ROOM_DIM_3D,
  effectiveFootprint,
  makeEmptyRoom3D,
  removeModuleAt,
  removeTopWallAt,
  resizeRoom3D,
  validateRoom3D,
  type CellPlacement,
  type DecoPlacement,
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
  paletteTab: EntryKind; // 'module' | 'wall' | 'deco'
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
const CELL_METERS = 4;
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

const ctx = $canvas.getContext('2d')!;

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
// Room list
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

// -----------------------------------------------------------------------------
// New / save / delete / duplicate
// -----------------------------------------------------------------------------

function newRoom(): void {
  if (state.dirty && !confirm('Discard unsaved changes?')) return;
  let id = prompt('New room id (lowercase letters, numbers, _ and -):', '');
  if (id == null) return;
  id = id.trim();
  if (!ID_PATTERN.test(id)) {
    alert('Invalid id — must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
    return;
  }
  if (state.roomList.includes(id)) {
    alert('Room id already exists');
    return;
  }
  state.currentRoom = makeEmptyRoom3D(id);
  state.selectedDecoIdx = null;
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
  if (state.dirty && !confirm('Discard unsaved changes to the current room?')) return;
  let id = prompt('Duplicate as:', r.id + '-copy');
  if (id == null) return;
  id = id.trim();
  if (!ID_PATTERN.test(id)) { alert('Invalid id'); return; }
  if (state.roomList.includes(id)) { alert('Already exists'); return; }
  state.currentRoom = { ...structuredClone(r), id };
  state.selectedDecoIdx = null;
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
    syncRoomChrome();
    renderAll();
    setStatus('Deleted', 'ok');
  } catch (err) {
    setStatus(`Delete failed: ${(err as Error).message}`, 'error');
  }
}

// -----------------------------------------------------------------------------
// Resize / kit change
// -----------------------------------------------------------------------------

function applyDimChange(): void {
  const r = state.currentRoom;
  if (!r) return;
  const w = clampRoomDim3D(parseInt($roomW.value, 10) || r.width);
  const h = clampRoomDim3D(parseInt($roomH.value, 10) || r.height);
  if (w === r.width && h === r.height) return;
  resizeRoom3D(r, w, h);
  state.selectedDecoIdx = null;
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
    // Decos: always show furniture, plus the room kit's decos (or all if no
    // room is open or filter overrides).
    const result: ManifestEntry[] = [];
    if (filter === 'auto') {
      if (r) result.push(...entriesByKind(r.kit, 'deco'));
      result.push(...entriesByKind('furniture', 'deco'));
    } else {
      result.push(...entriesByKind(filter, 'deco'));
    }
    return result;
  }

  // Modules / walls: pull from the active kit only.
  const kit: KitId =
    filter !== 'auto'
      ? filter
      : r
        ? r.kit
        : 'dungeon';
  if (kit === 'furniture') return []; // furniture only has decos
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
      const placeholder = document.createElement('div');
      placeholder.style.flex = '1';
      chip.appendChild(placeholder);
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
}

function setRotation(r: Rotation): void {
  state.rotation = r;
  $rotIndicator.textContent = ROT_LABELS[r]!;
}

function setTex(t: TexVariant): void {
  state.tex = t;
  const labels = ['0 colormap', '1 variation-a', '2 variation-b'];
  $texIndicator.textContent = labels[t]!;
}

// -----------------------------------------------------------------------------
// Canvas layout
// -----------------------------------------------------------------------------

interface CanvasLayout {
  cellPx: number;        // pixels per cell
  paddingPx: number;     // chrome (perimeter) thickness
  originPx: number;      // top-left of the interior grid, in canvas pixels
  width: number;
  height: number;
}

function computeLayout(): CanvasLayout {
  const r = state.currentRoom;
  const w = r?.width ?? DEFAULT_ROOM_DIM_3D;
  const h = r?.height ?? DEFAULT_ROOM_DIM_3D;
  // Fit into the available canvas-wrap area minus padding
  const wrap = $canvas.parentElement!;
  const availW = wrap.clientWidth - 32;
  const availH = wrap.clientHeight - 32;
  const denomW = w + 2; // +2 for perimeter chrome
  const denomH = h + 2;
  const cellByW = Math.floor(availW / denomW);
  const cellByH = Math.floor(availH / denomH);
  const cellPx = Math.max(24, Math.min(96, Math.min(cellByW, cellByH)));
  const paddingPx = cellPx; // chrome is one cell wide
  const widthPx = (w + 2) * cellPx;
  const heightPx = (h + 2) * cellPx;
  $canvas.width = widthPx;
  $canvas.height = heightPx;
  $canvas.style.width = `${widthPx}px`;
  $canvas.style.height = `${heightPx}px`;
  return {
    cellPx,
    paddingPx,
    originPx: paddingPx,
    width: widthPx,
    height: heightPx,
  };
}

// -----------------------------------------------------------------------------
// Image cache (Kenney preview PNGs)
// -----------------------------------------------------------------------------

const imageCache = new Map<string, HTMLImageElement>();

function getImage(url: string): HTMLImageElement | null {
  let img = imageCache.get(url);
  if (img) return img.complete && img.naturalWidth > 0 ? img : null;
  img = new Image();
  img.src = url;
  img.onload = () => render();
  imageCache.set(url, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

// -----------------------------------------------------------------------------
// Canvas rendering
// -----------------------------------------------------------------------------

function render(): void {
  const layout = computeLayout();
  ctx.clearRect(0, 0, layout.width, layout.height);

  const r = state.currentRoom;
  if (!r) {
    ctx.fillStyle = '#9aa2ad';
    ctx.font = '14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No room loaded. Click + to create one.', layout.width / 2, layout.height / 2);
    return;
  }

  drawChrome(layout, r);
  drawInteriorGrid(layout, r);
  drawCells(layout, r);
  drawDecos(layout, r);
  drawHover(layout, r);
}

function drawChrome(layout: CanvasLayout, r: RoomTemplate3D): void {
  const { cellPx, paddingPx, width, height } = layout;
  ctx.fillStyle = '#5a6172';
  // Top, bottom, left, right strips
  ctx.fillRect(0, 0, width, paddingPx);
  ctx.fillRect(0, height - paddingPx, width, paddingPx);
  ctx.fillRect(0, 0, paddingPx, height);
  ctx.fillRect(width - paddingPx, 0, paddingPx, height);
  // Corners
  ctx.fillStyle = '#1a1d23';
  ctx.fillRect(0, 0, paddingPx, paddingPx);
  ctx.fillRect(width - paddingPx, 0, paddingPx, paddingPx);
  ctx.fillRect(0, height - paddingPx, paddingPx, paddingPx);
  ctx.fillRect(width - paddingPx, height - paddingPx, paddingPx, paddingPx);

  // Doorways
  for (const d of r.doorways) {
    for (let i = 0; i < d.width; i++) {
      const cell = doorChromePixelRect(layout, r, d, i);
      ctx.fillStyle = '#6ea8ff';
      ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
      ctx.fillStyle = '#15171c';
      ctx.font = `${Math.floor(cellPx * 0.4)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(d.side, cell.x + cell.w / 2, cell.y + cell.h / 2);
    }
  }
}

function doorChromePixelRect(
  layout: CanvasLayout,
  _r: RoomTemplate3D,
  d: DoorwayDef,
  i: number,
): { x: number; y: number; w: number; h: number } {
  const { cellPx, originPx } = layout;
  switch (d.side) {
    case 'N': return { x: originPx + (d.position + i) * cellPx, y: 0, w: cellPx, h: cellPx };
    case 'S': return { x: originPx + (d.position + i) * cellPx, y: layout.height - cellPx, w: cellPx, h: cellPx };
    case 'W': return { x: 0, y: originPx + (d.position + i) * cellPx, w: cellPx, h: cellPx };
    case 'E': return { x: layout.width - cellPx, y: originPx + (d.position + i) * cellPx, w: cellPx, h: cellPx };
  }
}

function drawInteriorGrid(layout: CanvasLayout, r: RoomTemplate3D): void {
  const { cellPx, originPx } = layout;
  ctx.fillStyle = '#2c2f38';
  ctx.fillRect(originPx, originPx, r.width * cellPx, r.height * cellPx);
  ctx.strokeStyle = '#383d49';
  ctx.lineWidth = 1;
  for (let i = 0; i <= r.width; i++) {
    const x = originPx + i * cellPx;
    ctx.beginPath(); ctx.moveTo(x, originPx); ctx.lineTo(x, originPx + r.height * cellPx); ctx.stroke();
  }
  for (let i = 0; i <= r.height; i++) {
    const y = originPx + i * cellPx;
    ctx.beginPath(); ctx.moveTo(originPx, y); ctx.lineTo(originPx + r.width * cellPx, y); ctx.stroke();
  }
}

function drawCells(layout: CanvasLayout, r: RoomTemplate3D): void {
  const { cellPx, originPx } = layout;
  const mask = buildOccupancyMask(r);

  // Pass 1: shade cells covered by a multi-cell module's footprint
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (mask[y]![x]) {
        ctx.fillStyle = 'rgba(110, 168, 255, 0.08)';
        ctx.fillRect(originPx + x * cellPx, originPx + y * cellPx, cellPx, cellPx);
      }
    }
  }

  // Pass 2: modules (under walls)
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      for (const p of r.cells[y]![x]!) {
        const e = getEntry(p.entryId);
        if (e?.kind === 'module') drawModulePlacement(layout, r, x, y, p, e);
      }
    }
  }

  // Pass 3: walls (on top of modules)
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      for (const p of r.cells[y]![x]!) {
        const e = getEntry(p.entryId);
        if (e?.kind === 'wall') drawWallPlacement(layout, x, y, p, e);
      }
    }
  }
}

function drawModulePlacement(
  layout: CanvasLayout,
  r: RoomTemplate3D,
  x: number,
  y: number,
  p: CellPlacement,
  e: ManifestEntry,
): void {
  const { cellPx, originPx } = layout;
  const fp = e.footprintCells ?? [1, 1];
  const [w, h] = effectiveFootprint(fp, p.rotation);
  const px = originPx + x * cellPx;
  const py = originPx + y * cellPx;
  const pw = w * cellPx;
  const ph = h * cellPx;

  // Background fill so multi-cell modules read as one block
  ctx.fillStyle = `rgba(110, 168, 255, ${0.06 + 0.04 * p.tex})`;
  ctx.fillRect(px + 1, py + 1, pw - 2, ph - 2);

  if (e.preview) {
    const img = getImage(e.preview);
    if (img) {
      // Don't actually rotate the iso preview — it lies; show indicator instead.
      const pad = Math.max(2, Math.floor(cellPx * 0.08));
      ctx.drawImage(img, px + pad, py + pad, pw - 2 * pad, ph - 2 * pad);
    }
  }

  // Rotation indicator (arrow at top edge of footprint, pointing in rotation dir)
  drawRotationIndicator(ctx, px + pw / 2, py + pw / 2, p.rotation, cellPx * 0.6);

  // Border
  ctx.strokeStyle = '#6ea8ff';
  ctx.lineWidth = 2;
  ctx.strokeRect(px + 1, py + 1, pw - 2, ph - 2);

  // Texture variant pip
  ctx.fillStyle = '#b298f5';
  ctx.fillRect(px + 4, py + 4, 8, 8);
  ctx.fillStyle = '#15171c';
  ctx.font = `${Math.floor(cellPx * 0.18)}px ui-monospace, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(p.tex), px + 8, py + 8);
  void r;
}

function drawWallPlacement(
  layout: CanvasLayout,
  x: number,
  y: number,
  p: CellPlacement,
  _e: ManifestEntry,
): void {
  const { cellPx, originPx } = layout;
  const cx = originPx + x * cellPx;
  const cy = originPx + y * cellPx;
  const thickness = Math.max(4, Math.floor(cellPx * 0.14));
  ctx.fillStyle = '#e6e6e6';
  switch (p.rotation) {
    case 0: ctx.fillRect(cx, cy, cellPx, thickness); break;                                 // N (top)
    case 1: ctx.fillRect(cx + cellPx - thickness, cy, thickness, cellPx); break;            // E (right)
    case 2: ctx.fillRect(cx, cy + cellPx - thickness, cellPx, thickness); break;            // S (bottom)
    case 3: ctx.fillRect(cx, cy, thickness, cellPx); break;                                 // W (left)
  }
  // Tex variant pip on the wall
  ctx.fillStyle = '#b298f5';
  const pipR = 4;
  let pipX = cx + cellPx / 2;
  let pipY = cy + cellPx / 2;
  switch (p.rotation) {
    case 0: pipY = cy + thickness / 2; break;
    case 1: pipX = cx + cellPx - thickness / 2; break;
    case 2: pipY = cy + cellPx - thickness / 2; break;
    case 3: pipX = cx + thickness / 2; break;
  }
  ctx.beginPath(); ctx.arc(pipX, pipY, pipR, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#15171c';
  ctx.font = `9px ui-monospace, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(p.tex), pipX, pipY);
}

function drawRotationIndicator(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rot: Rotation,
  size: number,
): void {
  const r = size * 0.18;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
  ctx.beginPath();
  const angle = (rot * Math.PI) / 2 - Math.PI / 2;
  const tipX = cx + Math.cos(angle) * r;
  const tipY = cy + Math.sin(angle) * r;
  const baseLX = cx + Math.cos(angle + (Math.PI * 5) / 6) * r;
  const baseLY = cy + Math.sin(angle + (Math.PI * 5) / 6) * r;
  const baseRX = cx + Math.cos(angle - (Math.PI * 5) / 6) * r;
  const baseRY = cy + Math.sin(angle - (Math.PI * 5) / 6) * r;
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseLX, baseLY);
  ctx.lineTo(baseRX, baseRY);
  ctx.closePath();
  ctx.fill();
}

function drawDecos(layout: CanvasLayout, r: RoomTemplate3D): void {
  const { cellPx, originPx } = layout;
  r.decos.forEach((d, idx) => {
    const e = getEntry(d.entryId);
    const cxPx = originPx + (d.cellX + 0.5) * cellPx + (d.ox / CELL_METERS) * cellPx;
    const cyPx = originPx + (d.cellY + 0.5) * cellPx + (d.oy / CELL_METERS) * cellPx;
    const radius = Math.max(4, cellPx * 0.18);
    ctx.beginPath();
    ctx.arc(cxPx, cyPx, radius, 0, Math.PI * 2);
    ctx.fillStyle = e?.mount === 'wall' ? '#d9b765' : '#7bc88a';
    ctx.fill();
    if (idx === state.selectedDecoIdx) {
      ctx.strokeStyle = '#6ea8ff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // Rotation arrow inside the dot
    drawRotationIndicator(ctx, cxPx, cyPx, d.rotation, radius * 2);
  });
}

let hover: { canvasX: number; canvasY: number } | null = null;

function drawHover(layout: CanvasLayout, r: RoomTemplate3D): void {
  if (!hover || !state.selectedEntry) return;
  const e = state.selectedEntry;
  const cell = canvasToCell(layout, hover.canvasX, hover.canvasY);
  if (!cell || cell.zone !== 'interior') return;

  if (e.kind === 'module' && e.footprintCells) {
    const [w, h] = effectiveFootprint(e.footprintCells, state.rotation);
    const px = layout.originPx + cell.cx * layout.cellPx;
    const py = layout.originPx + cell.cy * layout.cellPx;
    const ok = canPlaceModule(r, cell.cx, cell.cy, e.footprintCells, state.rotation);
    ctx.strokeStyle = ok ? '#7bc88a' : '#d96b6b';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(px + 1, py + 1, w * layout.cellPx - 2, h * layout.cellPx - 2);
    ctx.setLineDash([]);
  } else if (e.kind === 'wall') {
    const px = layout.originPx + cell.cx * layout.cellPx;
    const py = layout.originPx + cell.cy * layout.cellPx;
    const t = Math.max(4, Math.floor(layout.cellPx * 0.14));
    ctx.fillStyle = 'rgba(110, 168, 255, 0.6)';
    switch (state.rotation) {
      case 0: ctx.fillRect(px, py, layout.cellPx, t); break;
      case 1: ctx.fillRect(px + layout.cellPx - t, py, t, layout.cellPx); break;
      case 2: ctx.fillRect(px, py + layout.cellPx - t, layout.cellPx, t); break;
      case 3: ctx.fillRect(px, py, t, layout.cellPx); break;
    }
  } else if (e.kind === 'deco') {
    const cxPx = hover.canvasX;
    const cyPx = hover.canvasY;
    ctx.fillStyle = 'rgba(123, 200, 138, 0.6)';
    ctx.beginPath();
    ctx.arc(cxPx, cyPx, Math.max(4, layout.cellPx * 0.18), 0, Math.PI * 2);
    ctx.fill();
  }
}

// -----------------------------------------------------------------------------
// Pointer → cell mapping
// -----------------------------------------------------------------------------

interface CellHit {
  zone: 'interior' | 'chrome-N' | 'chrome-S' | 'chrome-E' | 'chrome-W' | 'corner' | 'outside';
  cx: number;
  cy: number;
  perimPos: number; // for chrome zones, the position along the wall
  // For decos, sub-cell offset in meters relative to cell centre
  ox: number;
  oy: number;
}

function canvasToCell(layout: CanvasLayout, canvasX: number, canvasY: number): CellHit | null {
  const r = state.currentRoom;
  if (!r) return null;
  const { cellPx, paddingPx } = layout;
  if (canvasX < 0 || canvasY < 0 || canvasX >= layout.width || canvasY >= layout.height) return null;

  const ix = Math.floor((canvasX - paddingPx) / cellPx);
  const iy = Math.floor((canvasY - paddingPx) / cellPx);

  // Inside interior?
  if (ix >= 0 && ix < r.width && iy >= 0 && iy < r.height) {
    const localX = canvasX - paddingPx - ix * cellPx;
    const localY = canvasY - paddingPx - iy * cellPx;
    // ox/oy relative to cell centre in meters (-2..+2)
    const ox = (localX / cellPx - 0.5) * CELL_METERS;
    const oy = (localY / cellPx - 0.5) * CELL_METERS;
    return { zone: 'interior', cx: ix, cy: iy, perimPos: -1, ox, oy };
  }

  // Chrome zones
  const inTop = canvasY < paddingPx;
  const inBot = canvasY >= layout.height - paddingPx;
  const inLeft = canvasX < paddingPx;
  const inRight = canvasX >= layout.width - paddingPx;

  if (inTop && (inLeft || inRight)) return { zone: 'corner', cx: -1, cy: -1, perimPos: -1, ox: 0, oy: 0 };
  if (inBot && (inLeft || inRight)) return { zone: 'corner', cx: -1, cy: -1, perimPos: -1, ox: 0, oy: 0 };

  if (inTop) return { zone: 'chrome-N', cx: ix, cy: -1, perimPos: ix, ox: 0, oy: 0 };
  if (inBot) return { zone: 'chrome-S', cx: ix, cy: r.height, perimPos: ix, ox: 0, oy: 0 };
  if (inLeft) return { zone: 'chrome-W', cx: -1, cy: iy, perimPos: iy, ox: 0, oy: 0 };
  if (inRight) return { zone: 'chrome-E', cx: r.width, cy: iy, perimPos: iy, ox: 0, oy: 0 };

  return { zone: 'outside', cx: -1, cy: -1, perimPos: -1, ox: 0, oy: 0 };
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
  // Replace any existing wall at the same rotation in this cell.
  for (let i = stack.length - 1; i >= 0; i--) {
    const ex = getEntry(stack[i]!.entryId);
    if (ex?.kind === 'wall' && stack[i]!.rotation === state.rotation) {
      stack.splice(i, 1);
    }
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
  markDirty();
}

function eraseAt(cx: number, cy: number, canvasX: number, canvasY: number): void {
  const r = state.currentRoom;
  if (!r) return;
  // Priority: hit-test decos first (they're on top visually)
  const layout = lastLayout;
  if (layout) {
    const hit = pickDeco(layout, r, canvasX, canvasY);
    if (hit >= 0) {
      r.decos.splice(hit, 1);
      state.selectedDecoIdx = null;
      $decoPanel.classList.add('hidden');
      markDirty();
      return;
    }
  }
  // Then walls, then modules
  if (removeTopWallAt(r, cx, cy)) {
    markDirty();
    return;
  }
  removeModuleAt(r, cx, cy);
  markDirty();
}

function pickDeco(layout: CanvasLayout, r: RoomTemplate3D, canvasX: number, canvasY: number): number {
  const { cellPx, originPx } = layout;
  const radius = Math.max(4, cellPx * 0.18);
  for (let i = r.decos.length - 1; i >= 0; i--) {
    const d = r.decos[i]!;
    const cxPx = originPx + (d.cellX + 0.5) * cellPx + (d.ox / CELL_METERS) * cellPx;
    const cyPx = originPx + (d.cellY + 0.5) * cellPx + (d.oy / CELL_METERS) * cellPx;
    const dx = canvasX - cxPx;
    const dy = canvasY - cyPx;
    if (dx * dx + dy * dy <= radius * radius) return i;
  }
  return -1;
}

function toggleDoorway(zone: 'chrome-N' | 'chrome-S' | 'chrome-E' | 'chrome-W', pos: number): void {
  const r = state.currentRoom;
  if (!r) return;
  if (pos < 0) return;
  const side = zone.slice(-1) as DoorSide;
  const wallLen = side === 'N' || side === 'S' ? r.width : r.height;
  if (pos < 0 || pos >= wallLen) return;
  // Toggle: if a doorway covers this position, remove it; otherwise add a 1-cell doorway.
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
  $decoOx.value = String(d.ox.toFixed(2));
  $decoOy.value = String(d.oy.toFixed(2));
  $decoH.value = String(d.height.toFixed(2));
  $decoRot.value = String(d.rotation);
  $decoPanel.classList.remove('hidden');
  render();
}

function hideDecoPanel(): void {
  state.selectedDecoIdx = null;
  $decoPanel.classList.add('hidden');
  render();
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
// Mouse handlers
// -----------------------------------------------------------------------------

let lastLayout: CanvasLayout | null = null;

function eventCanvasXY(ev: MouseEvent): { x: number; y: number } {
  const rect = $canvas.getBoundingClientRect();
  const scaleX = $canvas.width / rect.width;
  const scaleY = $canvas.height / rect.height;
  return { x: (ev.clientX - rect.left) * scaleX, y: (ev.clientY - rect.top) * scaleY };
}

$canvas.addEventListener('mousemove', (ev) => {
  const { x, y } = eventCanvasXY(ev);
  hover = { canvasX: x, canvasY: y };
  render();
});
$canvas.addEventListener('mouseleave', () => { hover = null; render(); });

$canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

$canvas.addEventListener('mousedown', (ev) => {
  const r = state.currentRoom;
  if (!r) return;
  const layout = lastLayout ?? computeLayout();
  const { x, y } = eventCanvasXY(ev);
  const hit = canvasToCell(layout, x, y);
  if (!hit) return;

  // Right-click erase (interior only)
  if (ev.button === 2) {
    if (hit.zone === 'interior') eraseAt(hit.cx, hit.cy, x, y);
    return;
  }

  // Chrome click → toggle doorway
  if (hit.zone === 'chrome-N' || hit.zone === 'chrome-S' || hit.zone === 'chrome-E' || hit.zone === 'chrome-W') {
    toggleDoorway(hit.zone, hit.perimPos);
    return;
  }

  if (hit.zone !== 'interior') return;

  // Click on an existing deco selects it (overrides placement).
  const decoIdx = pickDeco(layout, r, x, y);
  if (decoIdx >= 0) {
    showDecoPanel(decoIdx);
    return;
  }

  // Otherwise place based on selection.
  const e = state.selectedEntry;
  if (!e) return;
  if (e.kind === 'module') placeModule(hit.cx, hit.cy);
  else if (e.kind === 'wall') placeWall(hit.cx, hit.cy);
  else if (e.kind === 'deco') placeDeco(hit.cx, hit.cy, hit.ox, hit.oy);
});

// -----------------------------------------------------------------------------
// Keyboard
// -----------------------------------------------------------------------------

document.addEventListener('keydown', (ev) => {
  // Skip if typing in an input
  const tgt = ev.target as HTMLElement | null;
  if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA')) return;

  if (ev.key === 's' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    void save();
    return;
  }
  if (ev.key === 'r' || ev.key === 'R') {
    setRotation(((state.rotation + 1) % 4) as Rotation);
    render();
    return;
  }
  if (ev.key === 't' || ev.key === 'T') {
    setTex(((state.tex + 1) % 3) as TexVariant);
    render();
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
    ['Size', `${r.width} × ${r.height} cells (${r.width * CELL_METERS} × ${r.height * CELL_METERS} m)`],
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
  lastLayout = computeLayout();
  render();
  renderValidation();
  renderPalette();
  renderRoomList();
}

window.addEventListener('resize', () => {
  lastLayout = computeLayout();
  render();
});

// -----------------------------------------------------------------------------
// Wire up DOM
// -----------------------------------------------------------------------------

$btnNew.onclick = () => newRoom();
$btnSave.onclick = () => void save();
$btnDuplicate.onclick = () => void duplicate();
$btnDelete.onclick = () => void del();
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
  try {
    await refreshRoomList();
  } catch (err) {
    setStatus(`Could not list rooms: ${(err as Error).message}`, 'error');
  }
  setStatus(state.roomList.length === 0 ? 'No 3D rooms yet — click + to create one.' : 'Ready');
  // Sanity-check the manifest is loaded (3 kits)
  console.info('[editor3d] manifests:', Object.keys(MANIFESTS).map((k) => `${k}=${MANIFESTS[k as KitId].entries.length}`).join(', '));
  syncRoomChrome();
  renderAll();
}

void boot();
