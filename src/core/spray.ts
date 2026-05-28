// Spray-can marks: runtime per-maze-instance annotation layer the player uses
// to map the non-Euclidean maze. Marks are NOT room-template data — they live
// only for the lifetime of one generated maze. They are keyed by room *instance*
// id (`RoomInstance.id`), so two reused copies of the same template (used at
// high difficulty to confuse the player) keep independent marks, and a room seen
// through a non-Euclidean loop shows the same marks as when stood in.
//
// Shared by both renderers: 2D draws a tinted sprite per cell, 3D projects a
// decal. The storage model is identical.

// Six colors, shared with the quest buttons so the player can color-code marks
// to buttons. Index order is the palette order (also the 1-6 key order).
export const SPRAY_COLORS = [
  '#ff4040', // 0 Red
  '#40e060', // 1 Green
  '#4080ff', // 2 Blue
  '#40e0e0', // 3 Cyan
  '#b060ff', // 4 Purple
  '#ffe040', // 5 Yellow
] as const;

export const SPRAY_COLOR_COUNT = SPRAY_COLORS.length;

export type ColorIndex = 0 | 1 | 2 | 3 | 4 | 5;

function cellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

export class SprayLayer {
  // instanceId -> ("cx,cy" -> colorIndex). One mark per cell, last spray wins.
  private marks = new Map<number, Map<string, ColorIndex>>();

  mark(roomId: number, cx: number, cy: number, color: ColorIndex): void {
    let room = this.marks.get(roomId);
    if (!room) {
      room = new Map();
      this.marks.set(roomId, room);
    }
    room.set(cellKey(cx, cy), color);
  }

  get(roomId: number): ReadonlyMap<string, ColorIndex> | undefined {
    return this.marks.get(roomId);
  }

  clear(): void {
    this.marks.clear();
  }
}

// Parse a "cx,cy" key back into integer cell coordinates.
export function parseCellKey(key: string): { cx: number; cy: number } {
  const i = key.indexOf(',');
  return { cx: Number(key.slice(0, i)), cy: Number(key.slice(i + 1)) };
}

// 3D marks are surface points, not cells: the player sprays the spot they aim
// at, on any surface. Position + normal are in the room's LOCAL frame (the
// renderer reuses one group per instance across portal transforms, so marks
// must be transform-independent). Unlike 2D, marks accumulate — there's no
// cell to overwrite.
export interface Mark3D {
  x: number; y: number; z: number;     // room-local position
  nx: number; ny: number; nz: number;  // room-local surface normal (unit)
  color: ColorIndex;
}

export class SprayLayer3D {
  private marks = new Map<number, Mark3D[]>();

  add(roomId: number, mark: Mark3D): void {
    let arr = this.marks.get(roomId);
    if (!arr) {
      arr = [];
      this.marks.set(roomId, arr);
    }
    arr.push(mark);
  }

  get(roomId: number): readonly Mark3D[] | undefined {
    return this.marks.get(roomId);
  }

  clear(): void {
    this.marks.clear();
  }
}
