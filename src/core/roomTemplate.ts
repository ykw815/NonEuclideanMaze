import type { DoorwayDef, DoorSide } from './doorway';
import { doorwayTiles } from './doorway';

export interface RoomTemplate {
  id: string;
  name: string;
  width: number;
  height: number;
  doorways: DoorwayDef[];
}

export const MIN_ROOM_DIM = 3;
export const MAX_ROOM_DIM = 24;

export function makeEmptyRoom(id: string, name: string, width = 6, height = 5): RoomTemplate {
  return { id, name, width, height, doorways: [] };
}

export function clampRoomDim(n: number): number {
  return Math.max(MIN_ROOM_DIM, Math.min(MAX_ROOM_DIM, Math.floor(n)));
}

// Validation: a room is valid if every doorway fits on its wall and
// no two doorways on the same side overlap.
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

  const bySide: Record<DoorSide, DoorwayDef[]> = { N: [], S: [], E: [], W: [] };
  for (const d of room.doorways) {
    bySide[d.side].push(d);
    const wallLength = (d.side === 'N' || d.side === 'S') ? room.width : room.height;
    if (d.width < 1) {
      issues.push({ level: 'error', message: `Doorway ${d.id} width < 1.` });
    }
    if (d.position < 0 || d.position + d.width > wallLength) {
      issues.push({ level: 'error', message: `Doorway ${d.id} (${d.side}@${d.position}+${d.width}) is off-wall.` });
    }
    for (const tile of doorwayTiles(d, room.width, room.height)) {
      // Doorways must not occupy corner tiles, since corners belong to two walls.
      const isCorner =
        (tile.x === 0 || tile.x === room.width - 1) &&
        (tile.y === 0 || tile.y === room.height - 1);
      if (isCorner) {
        issues.push({ level: 'error', message: `Doorway ${d.id} occupies corner tile (${tile.x},${tile.y}).` });
        break;
      }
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
