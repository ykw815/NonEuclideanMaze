import type { DoorwayDef, DoorSide } from './doorway';
import { isValidTileId } from './tileset';

// A tile id, or null for "no tile painted" (renders as empty floor).
export type TileId = number | null;

// 2D grids are indexed [y][x]. Outer length = height (rows), inner = width.
export type TileGrid = TileId[][];
export type WalkGrid = boolean[][];

export interface RoomTemplate {
  id: string;
  width: number;      // INTERIOR width (perimeter is editor-only, not stored)
  height: number;     // INTERIOR height
  tiles: TileGrid;    // tiles[y][x]
  walkable: WalkGrid; // walkable[y][x]; default true
  doorways: DoorwayDef[]; // position is along the interior edge (0..width-1 / 0..height-1)
}

export const MIN_ROOM_DIM = 3;
export const MAX_ROOM_DIM = 24;

export function makeGrid<T>(width: number, height: number, value: T): T[][] {
  const out: T[][] = [];
  for (let y = 0; y < height; y++) {
    const row: T[] = [];
    for (let x = 0; x < width; x++) row.push(value);
    out.push(row);
  }
  return out;
}

export function makeEmptyRoom(id: string, width = 5, height = 5): RoomTemplate {
  return {
    id,
    width,
    height,
    tiles: makeGrid<TileId>(width, height, null),
    walkable: makeGrid(width, height, true),
    doorways: [],
  };
}

export function clampRoomDim(n: number): number {
  return Math.max(MIN_ROOM_DIM, Math.min(MAX_ROOM_DIM, Math.floor(n)));
}

// Resize a grid in-place by clipping or padding with `fill`.
function resizeGrid<T>(grid: T[][], newW: number, newH: number, fill: T): T[][] {
  const out: T[][] = [];
  for (let y = 0; y < newH; y++) {
    const row: T[] = [];
    const src = grid[y];
    for (let x = 0; x < newW; x++) {
      const v = src?.[x];
      row.push(v === undefined ? fill : v);
    }
    out.push(row);
  }
  return out;
}

export function resizeRoom(room: RoomTemplate, newW: number, newH: number): void {
  room.tiles = resizeGrid<TileId>(room.tiles, newW, newH, null);
  room.walkable = resizeGrid(room.walkable, newW, newH, true);
  room.width = newW;
  room.height = newH;
  // Drop any doorways whose extent now exceeds the wall.
  room.doorways = room.doorways.filter((d) => {
    const wallLen = d.side === 'N' || d.side === 'S' ? newW : newH;
    return d.position >= 0 && d.position + d.width <= wallLen;
  });
}

// Accept the new format directly or migrate from the prior (perimeter-included,
// `decorations` array) format. Tolerates missing fields.
export function normalizeRoom(raw: Record<string, unknown> & { id: string }): RoomTemplate {
  const hasTiles2D =
    Array.isArray(raw.tiles) &&
    raw.tiles.length > 0 &&
    Array.isArray((raw.tiles as unknown[])[0]);

  if (hasTiles2D) {
    const w = (raw.width as number) ?? 5;
    const h = (raw.height as number) ?? 5;
    const tiles = raw.tiles as TileGrid;
    const walkable = (raw.walkable as WalkGrid | undefined) ?? makeGrid(w, h, true);
    return {
      id: raw.id,
      width: w,
      height: h,
      tiles: resizeGrid<TileId>(tiles, w, h, null),
      walkable: resizeGrid(walkable, w, h, true),
      doorways: (raw.doorways as DoorwayDef[] | undefined) ?? [],
    };
  }

  // Migrate the old perimeter-included + decorations format.
  const oldW = (raw.width as number) ?? 7;
  const oldH = (raw.height as number) ?? 7;
  const newW = Math.max(MIN_ROOM_DIM, oldW - 2);
  const newH = Math.max(MIN_ROOM_DIM, oldH - 2);
  const tiles = makeGrid<TileId>(newW, newH, null);
  const oldDecos = (raw.decorations as { x: number; y: number; tileId: number }[] | undefined) ?? [];
  for (const d of oldDecos) {
    const ix = d.x - 1;
    const iy = d.y - 1;
    if (ix >= 0 && ix < newW && iy >= 0 && iy < newH) {
      const row = tiles[iy]!;
      row[ix] = d.tileId;
    }
  }
  const walkable = makeGrid(newW, newH, true);
  const oldDoors = (raw.doorways as DoorwayDef[] | undefined) ?? [];
  const doorways = oldDoors
    .map((d) => ({ ...d, position: d.position - 1 }))
    .filter((d) => {
      const wallLen = d.side === 'N' || d.side === 'S' ? newW : newH;
      return d.position >= 0 && d.position + d.width <= wallLen;
    });
  return { id: raw.id, width: newW, height: newH, tiles, walkable, doorways };
}

export interface RoomValidationIssue {
  level: 'error' | 'warning';
  message: string;
}

export function validateRoom(room: RoomTemplate): RoomValidationIssue[] {
  const issues: RoomValidationIssue[] = [];

  if (room.width < MIN_ROOM_DIM || room.height < MIN_ROOM_DIM) {
    issues.push({ level: 'error', message: `Room too small (min ${MIN_ROOM_DIM} per side).` });
  }
  if (room.width > MAX_ROOM_DIM || room.height > MAX_ROOM_DIM) {
    issues.push({ level: 'error', message: `Room too large (max ${MAX_ROOM_DIM} per side).` });
  }

  if (room.tiles.length !== room.height) {
    issues.push({ level: 'error', message: `tiles[] rows = ${room.tiles.length}, expected ${room.height}.` });
  }
  for (let y = 0; y < room.tiles.length; y++) {
    const row = room.tiles[y]!;
    if (row.length !== room.width) {
      issues.push({ level: 'error', message: `tiles[${y}] cols = ${row.length}, expected ${room.width}.` });
    }
    for (let x = 0; x < row.length; x++) {
      const t = row[x];
      if (t !== null && t !== undefined && !isValidTileId(t)) {
        issues.push({ level: 'error', message: `Invalid tileId ${t} at (${x},${y}).` });
      }
    }
  }
  if (room.walkable.length !== room.height) {
    issues.push({ level: 'error', message: `walkable[] rows = ${room.walkable.length}, expected ${room.height}.` });
  }

  const bySide: Record<DoorSide, DoorwayDef[]> = { N: [], S: [], E: [], W: [] };
  for (const d of room.doorways) {
    bySide[d.side].push(d);
    const wallLen = d.side === 'N' || d.side === 'S' ? room.width : room.height;
    if (d.width < 1) {
      issues.push({ level: 'error', message: `Doorway ${d.id} width < 1.` });
    }
    if (d.position < 0 || d.position + d.width > wallLen) {
      issues.push({ level: 'error', message: `Doorway ${d.id} (${d.side}@${d.position}+${d.width}) is off-wall.` });
    }
  }
  for (const side of ['N', 'S', 'E', 'W'] as DoorSide[]) {
    const sorted = [...bySide[side]].sort((a, b) => a.position - b.position);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      if (prev.position + prev.width > cur.position) {
        issues.push({
          level: 'error',
          message: `Doorways on ${side} overlap: ${prev.id} and ${cur.id}.`,
        });
      }
    }
  }
  if (room.doorways.length < 2) {
    issues.push({ level: 'warning', message: 'Rooms typically need 2+ doorways to be useful in a maze.' });
  }

  return issues;
}
