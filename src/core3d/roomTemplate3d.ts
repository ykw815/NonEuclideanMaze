import type { DoorwayDef, DoorSide } from '../core/doorway';
import { getEntry, type EntryKind } from './manifest';

// 3D room data model. See CLAUDE.md "3D rooms (modules + walls + decos +
// texture variant)" for the design rationale. In short:
//   - cells[y][x] holds a stack of placements (module + walls, etc.).
//   - decos is a flat list of sub-cell props with free (ox, oy, height, rot).
//   - doorways are declared on the perimeter same as 2D (no auto gate mesh).
//
// World coordinates: X right, Y up, Z forward. Editor screen Y maps to world
// Z. Cell (x, y) covers world X∈[x·4, (x+1)·4], Z∈[y·4, (y+1)·4].

export type Rotation = 0 | 1 | 2 | 3;
export type TexVariant = 0 | 1 | 2;
export type Kit3D = 'dungeon' | 'space';

export interface CellPlacement {
  entryId: string;       // manifest key, e.g. 'dungeon:corridor-corner'
  rotation: Rotation;    // module: around cell centre; wall: picks N/E/S/W edge
  tex: TexVariant;       // colormap variant (ignored for furniture)
}

export type CellStack = CellPlacement[];

export interface DecoPlacement {
  entryId: string;       // manifest key, e.g. 'furniture:bench'
  cellX: number;         // owning cell column (world X cell index)
  cellY: number;         // owning cell row (world Z cell index)
  ox: number;            // sub-cell offset in meters along world X (−2..+2 around centre)
  oy: number;            // sub-cell offset in meters along world Z
  height: number;        // world Y in meters (0 = on floor)
  rotation: Rotation;
}

export interface RoomTemplate3D {
  id: string;
  width: number;         // interior cells along X
  height: number;        // interior cells along Z
  kit: Kit3D;            // primary biome (matches the dungeon/space manifest)
  cells: CellStack[][];  // cells[y][x] — y is Z-row, x is X-column
  decos: DecoPlacement[];
  doorways: DoorwayDef[];
}

export const MIN_ROOM_DIM_3D = 3;
export const MAX_ROOM_DIM_3D = 16;
export const DEFAULT_ROOM_DIM_3D = 5;

export function clampRoomDim3D(n: number): number {
  return Math.max(MIN_ROOM_DIM_3D, Math.min(MAX_ROOM_DIM_3D, Math.floor(n)));
}

export function makeCellGrid(width: number, height: number): CellStack[][] {
  const out: CellStack[][] = [];
  for (let y = 0; y < height; y++) {
    const row: CellStack[] = [];
    for (let x = 0; x < width; x++) row.push([]);
    out.push(row);
  }
  return out;
}

export function makeEmptyRoom3D(
  id: string,
  kit: Kit3D = 'dungeon',
  width = DEFAULT_ROOM_DIM_3D,
  height = DEFAULT_ROOM_DIM_3D,
): RoomTemplate3D {
  return {
    id,
    width,
    height,
    kit,
    cells: makeCellGrid(width, height),
    decos: [],
    doorways: [],
  };
}

// Resize: clip / pad cells. Drop decos whose owning cell goes away. Drop
// doorways whose extent overflows the new perimeter.
export function resizeRoom3D(room: RoomTemplate3D, newW: number, newH: number): void {
  const out = makeCellGrid(newW, newH);
  for (let y = 0; y < newH; y++) {
    const src = room.cells[y];
    if (!src) continue;
    const dstRow = out[y]!;
    for (let x = 0; x < newW; x++) {
      const stack = src[x];
      if (stack) dstRow[x] = stack;
    }
  }
  room.cells = out;
  room.width = newW;
  room.height = newH;
  room.decos = room.decos.filter((d) => d.cellX >= 0 && d.cellX < newW && d.cellY >= 0 && d.cellY < newH);
  room.doorways = room.doorways.filter((d) => {
    const wallLen = d.side === 'N' || d.side === 'S' ? newW : newH;
    return d.position >= 0 && d.position + d.width <= wallLen;
  });
}

// Rotation 1 / 3 swap an entry's footprint dims.
export function effectiveFootprint(
  fp: readonly [number, number],
  rotation: Rotation,
): [number, number] {
  return rotation % 2 === 0 ? [fp[0], fp[1]] : [fp[1], fp[0]];
}

// Computes a derived "occupied" mask: cells covered by a module's footprint
// (other than the anchor) but not themselves anchors. Used to prevent
// overlapping module placement.
export function buildOccupancyMask(room: RoomTemplate3D): boolean[][] {
  const mask: boolean[][] = [];
  for (let y = 0; y < room.height; y++) {
    const row: boolean[] = new Array(room.width).fill(false);
    mask.push(row);
  }
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      for (const p of room.cells[y]![x]!) {
        const e = getEntry(p.entryId);
        if (!e || e.kind !== 'module' || !e.footprintCells) continue;
        const [w, h] = effectiveFootprint(e.footprintCells, p.rotation);
        for (let dy = 0; dy < h; dy++) {
          for (let dx = 0; dx < w; dx++) {
            if (dy === 0 && dx === 0) continue;
            const cx = x + dx;
            const cy = y + dy;
            if (cx >= 0 && cx < room.width && cy >= 0 && cy < room.height) {
              mask[cy]![cx] = true;
            }
          }
        }
      }
    }
  }
  return mask;
}

// True if a module with the given footprint at the given rotation can be
// placed at anchor (x, y) without colliding with existing modules, going
// off-grid, or stacking on top of another module in the anchor cell.
export function canPlaceModule(
  room: RoomTemplate3D,
  x: number,
  y: number,
  footprint: readonly [number, number],
  rotation: Rotation,
): boolean {
  const [w, h] = effectiveFootprint(footprint, rotation);
  if (x < 0 || y < 0 || x + w > room.width || y + h > room.height) return false;

  const mask = buildOccupancyMask(room);
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const cx = x + dx;
      const cy = y + dy;
      if (mask[cy]![cx]) return false; // covered by another module's footprint
      // The anchor cell of an existing module also conflicts:
      const stack = room.cells[cy]![cx]!;
      for (const p of stack) {
        const e = getEntry(p.entryId);
        if (e?.kind === 'module') return false;
      }
    }
  }
  return true;
}

// Remove every module placement covered by (anchor or footprint) at the
// given cell. Walls / decos sharing the cell are untouched.
export function removeModuleAt(room: RoomTemplate3D, x: number, y: number): void {
  // Find anchor cell of the module covering (x, y). If (x, y) itself has a
  // module, remove from there. Otherwise scan up/left for the anchor.
  const direct = room.cells[y]?.[x]?.findIndex((p) => getEntry(p.entryId)?.kind === 'module');
  if (direct != null && direct >= 0) {
    room.cells[y]![x]!.splice(direct, 1);
    return;
  }
  // Find the anchor whose footprint covers (x, y).
  for (let ay = 0; ay <= y; ay++) {
    for (let ax = 0; ax <= x; ax++) {
      const stack = room.cells[ay]?.[ax];
      if (!stack) continue;
      for (let i = 0; i < stack.length; i++) {
        const p = stack[i]!;
        const e = getEntry(p.entryId);
        if (!e || e.kind !== 'module' || !e.footprintCells) continue;
        const [w, h] = effectiveFootprint(e.footprintCells, p.rotation);
        if (x >= ax && x < ax + w && y >= ay && y < ay + h) {
          stack.splice(i, 1);
          return;
        }
      }
    }
  }
}

// Remove the topmost non-module placement (i.e., wall) at (x, y).
export function removeTopWallAt(room: RoomTemplate3D, x: number, y: number): boolean {
  const stack = room.cells[y]?.[x];
  if (!stack || stack.length === 0) return false;
  for (let i = stack.length - 1; i >= 0; i--) {
    const e = getEntry(stack[i]!.entryId);
    if (e?.kind === 'wall') {
      stack.splice(i, 1);
      return true;
    }
  }
  return false;
}

// Convert raw JSON to a normalized RoomTemplate3D. Tolerates missing fields.
export function normalizeRoom3D(raw: Record<string, unknown> & { id: string }): RoomTemplate3D {
  const w = clampRoomDim3D((raw.width as number | undefined) ?? DEFAULT_ROOM_DIM_3D);
  const h = clampRoomDim3D((raw.height as number | undefined) ?? DEFAULT_ROOM_DIM_3D);
  const kit = ((raw.kit as Kit3D | undefined) ?? 'dungeon');
  const cells = (raw.cells as CellStack[][] | undefined) ?? makeCellGrid(w, h);
  const decos = (raw.decos as DecoPlacement[] | undefined) ?? [];
  const doorways = (raw.doorways as DoorwayDef[] | undefined) ?? [];
  const room: RoomTemplate3D = { id: raw.id, width: w, height: h, kit, cells, decos, doorways };
  // Re-shape cells to (w, h) in case the file has the wrong dims.
  resizeRoom3D(room, w, h);
  return room;
}

export interface Room3DValidationIssue {
  level: 'error' | 'warning';
  message: string;
}

export function validateRoom3D(room: RoomTemplate3D): Room3DValidationIssue[] {
  const issues: Room3DValidationIssue[] = [];
  if (room.width < MIN_ROOM_DIM_3D || room.height < MIN_ROOM_DIM_3D) {
    issues.push({ level: 'error', message: `Room too small (min ${MIN_ROOM_DIM_3D} per side).` });
  }
  if (room.width > MAX_ROOM_DIM_3D || room.height > MAX_ROOM_DIM_3D) {
    issues.push({ level: 'error', message: `Room too large (max ${MAX_ROOM_DIM_3D} per side).` });
  }
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const stack = room.cells[y]?.[x];
      if (!stack) {
        issues.push({ level: 'error', message: `Missing cell stack at (${x},${y}).` });
        continue;
      }
      for (const p of stack) {
        const e = getEntry(p.entryId);
        if (!e) {
          issues.push({ level: 'error', message: `Unknown entry ${p.entryId} at (${x},${y}).` });
        }
      }
    }
  }
  for (const d of room.doorways) {
    const wallLen = d.side === 'N' || d.side === 'S' ? room.width : room.height;
    if (d.position < 0 || d.position + d.width > wallLen) {
      issues.push({ level: 'error', message: `Doorway ${d.id} (${d.side}@${d.position}+${d.width}) is off-wall.` });
    }
  }
  if (room.doorways.length < 2) {
    issues.push({ level: 'warning', message: 'Rooms typically need 2+ doorways to be useful in a maze.' });
  }
  return issues;
}

export type { DoorSide, DoorwayDef, EntryKind };
