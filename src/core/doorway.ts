// Coordinate convention for a room of size width x height tiles:
//   - tile (0,0) is top-left, x increases east, y increases south
//   - N wall is the top edge; a doorway on N at position p covers
//     tiles (p, 0) through (p + width - 1, 0)
//   - S wall is the bottom edge; position is also an x-coordinate
//   - W wall is the left edge; position is a y-coordinate
//   - E wall is the right edge; position is a y-coordinate

export type DoorSide = 'N' | 'S' | 'E' | 'W';

export const DOOR_SIDES: readonly DoorSide[] = ['N', 'S', 'E', 'W'];

export interface DoorwayDef {
  id: string;
  side: DoorSide;
  position: number;
  width: number;
}

export function oppositeSide(side: DoorSide): DoorSide {
  switch (side) {
    case 'N': return 'S';
    case 'S': return 'N';
    case 'E': return 'W';
    case 'W': return 'E';
  }
}

// Returns the tile coordinates this doorway covers along its wall.
export function doorwayTiles(
  d: DoorwayDef,
  roomWidth: number,
  roomHeight: number,
): { x: number; y: number }[] {
  const tiles: { x: number; y: number }[] = [];
  for (let i = 0; i < d.width; i++) {
    switch (d.side) {
      case 'N': tiles.push({ x: d.position + i, y: 0 }); break;
      case 'S': tiles.push({ x: d.position + i, y: roomHeight - 1 }); break;
      case 'W': tiles.push({ x: 0, y: d.position + i }); break;
      case 'E': tiles.push({ x: roomWidth - 1, y: d.position + i }); break;
    }
  }
  return tiles;
}
