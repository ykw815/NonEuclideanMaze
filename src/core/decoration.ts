export interface DecorationDef {
  x: number;
  y: number;
  tileId: number;
}

// Decorations may only sit on interior floor tiles, never the perimeter.
export function isInteriorCell(
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  return x > 0 && x < width - 1 && y > 0 && y < height - 1;
}
