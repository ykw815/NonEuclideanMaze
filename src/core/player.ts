import type { RoomTemplate } from './roomTemplate';
import type { DoorwayDef, DoorSide } from './doorway';
import type { Maze } from './mazeGraph';
import { partnerOf, roomById, doorwayOnRoom, openDoorwaysFor } from './mazeGraph';

// World units = tile units. The player is a circle that moves freely; collision
// is resolved per-axis so sliding along walls works.

export interface Player {
  x: number;       // tile units, fractional
  y: number;
  radius: number;  // tile units
  speed: number;   // tiles per second
}

export interface MazePlayer extends Player {
  currentRoomId: number;
}

export function makePlayer(x: number, y: number): Player {
  // Collision radius is ~1 pixel at 40 px/tile — small enough that single-tile
  // doorways never feel like a squeeze. The visual sprite is independent and
  // is rendered roughly tile-sized by the renderer.
  // Speed is uniform (no sprint) so the quest's per-leg timer is honest; raised
  // 50% from the old 4.5 when sprint was removed.
  return { x, y, radius: 0.02, speed: 6.75 };
}

// True if the integer cell (cx, cy) is solid for the player. Cells outside the
// room interior are solid unless they're the 1-cell extension of an *open*
// doorway — those let the player cross the threshold before teleporting.
export function isCellSolid(
  room: RoomTemplate,
  cx: number,
  cy: number,
  openDoorways: readonly DoorwayDef[] = [],
): boolean {
  if (cx >= 0 && cy >= 0 && cx < room.width && cy < room.height) {
    const row = room.walkable[cy];
    if (!row) return true;
    return row[cx] === false;
  }
  // Out of bounds — walkable only if this is an open doorway's 1-cell extension.
  for (const d of openDoorways) {
    switch (d.side) {
      case 'N': if (cy === -1 && cx >= d.position && cx < d.position + d.width) return false; break;
      case 'S': if (cy === room.height && cx >= d.position && cx < d.position + d.width) return false; break;
      case 'W': if (cx === -1 && cy >= d.position && cy < d.position + d.width) return false; break;
      case 'E': if (cx === room.width && cy >= d.position && cy < d.position + d.width) return false; break;
    }
  }
  return true;
}

// Resolve circle-vs-AABB along a single axis. `axis` is the axis the player
// just moved along; we only push back on that axis so motion on the other axis
// is unaffected (gives sliding behavior).
function resolveAxis(
  room: RoomTemplate,
  p: Player,
  axis: 'x' | 'y',
  openDoorways: readonly DoorwayDef[],
): void {
  // Sweep one extra cell past the perimeter so doorway extensions are checked.
  const minCX = Math.floor(p.x - p.radius) - 1;
  const maxCX = Math.floor(p.x + p.radius) + 1;
  const minCY = Math.floor(p.y - p.radius) - 1;
  const maxCY = Math.floor(p.y + p.radius) + 1;

  for (let cy = minCY; cy <= maxCY; cy++) {
    for (let cx = minCX; cx <= maxCX; cx++) {
      if (!isCellSolid(room, cx, cy, openDoorways)) continue;

      const closestX = Math.max(cx, Math.min(p.x, cx + 1));
      const closestY = Math.max(cy, Math.min(p.y, cy + 1));
      const dx = p.x - closestX;
      const dy = p.y - closestY;
      const distSq = dx * dx + dy * dy;
      if (distSq >= p.radius * p.radius) continue;

      if (axis === 'x') {
        if (p.x < cx + 0.5) p.x = cx - p.radius - 1e-4;
        else                p.x = cx + 1 + p.radius + 1e-4;
      } else {
        if (p.y < cy + 0.5) p.y = cy - p.radius - 1e-4;
        else                p.y = cy + 1 + p.radius + 1e-4;
      }
    }
  }
}

export function movePlayer(
  room: RoomTemplate,
  p: Player,
  dx: number,
  dy: number,
  openDoorways: readonly DoorwayDef[] = [],
): void {
  if (dx !== 0) {
    p.x += dx;
    resolveAxis(room, p, 'x', openDoorways);
  }
  if (dy !== 0) {
    p.y += dy;
    resolveAxis(room, p, 'y', openDoorways);
  }
}

// Pick a spawn near the geometric centre of the room, scanning outward to the
// first walkable cell. Falls back to (w/2, h/2) if everything is blocked.
export function pickSpawn(room: RoomTemplate): { x: number; y: number } {
  const cx0 = Math.floor(room.width / 2);
  const cy0 = Math.floor(room.height / 2);
  const maxR = Math.max(room.width, room.height);
  for (let r = 0; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const cx = cx0 + dx;
        const cy = cy0 + dy;
        if (!isCellSolid(room, cx, cy)) {
          return { x: cx + 0.5, y: cy + 0.5 };
        }
      }
    }
  }
  return { x: room.width / 2, y: room.height / 2 };
}

// Returns the doorway whose perimeter line the player has just crossed, or
// null. Crossing means the player centre is now on the outside of the room at
// a coord that falls within an open doorway's span.
function crossedDoorway(
  room: RoomTemplate,
  p: Player,
  openDoorways: readonly DoorwayDef[],
): DoorwayDef | null {
  for (const d of openDoorways) {
    switch (d.side) {
      case 'N': if (p.y < 0           && p.x >= d.position && p.x < d.position + d.width) return d; break;
      case 'S': if (p.y > room.height && p.x >= d.position && p.x < d.position + d.width) return d; break;
      case 'W': if (p.x < 0           && p.y >= d.position && p.y < d.position + d.width) return d; break;
      case 'E': if (p.x > room.width  && p.y >= d.position && p.y < d.position + d.width) return d; break;
    }
  }
  return null;
}

// Map the player's position from "just past doorway d on room A" to "just
// inside the partner doorway on room B" while preserving the overshoot so the
// motion feels continuous.
function remapAcross(
  prev: RoomTemplate,
  prevDoor: DoorwayDef,
  next: RoomTemplate,
  nextDoor: DoorwayDef,
  p: Player,
): void {
  switch (prevDoor.side) {
    case 'N': {
      const offset = p.x - prevDoor.position;       // 0..width
      p.x = nextDoor.position + offset;
      p.y = next.height + p.y;                      // p.y is small negative
      return;
    }
    case 'S': {
      const offset = p.x - prevDoor.position;
      p.x = nextDoor.position + offset;
      p.y = p.y - prev.height;                      // p.y was > prev.height
      return;
    }
    case 'W': {
      const offset = p.y - prevDoor.position;
      p.y = nextDoor.position + offset;
      p.x = next.width + p.x;                       // p.x is small negative
      return;
    }
    case 'E': {
      const offset = p.y - prevDoor.position;
      p.y = nextDoor.position + offset;
      p.x = p.x - prev.width;                       // p.x was > prev.width
      return;
    }
  }
}

// Move the player within the current room and, if they cross an open doorway,
// teleport them into the partner room (updating currentRoomId).
export function stepMazePlayer(
  maze: Maze,
  p: MazePlayer,
  dx: number,
  dy: number,
): void {
  const inst = roomById(maze, p.currentRoomId);
  if (!inst) return;
  const room = inst.template;
  const open = openDoorwaysFor(maze, p.currentRoomId);

  movePlayer(room, p, dx, dy, open);

  const crossed = crossedDoorway(room, p, open);
  if (!crossed) return;

  const partner = partnerOf(maze, p.currentRoomId, crossed.id);
  if (!partner) return;
  const nextInst = roomById(maze, partner.roomId);
  if (!nextInst) return;
  const nextDoor = doorwayOnRoom(nextInst, partner.doorwayId);
  if (!nextDoor) return;

  remapAcross(room, crossed, nextInst.template, nextDoor, p);
  p.currentRoomId = partner.roomId;
}

export type { DoorSide };
