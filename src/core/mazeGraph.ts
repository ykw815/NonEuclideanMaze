import type { RoomTemplate } from './roomTemplate';
import type { DoorSide, DoorwayDef } from './doorway';

// A maze is a graph: nodes are room instances (placed copies of templates),
// edges are 1-to-1 doorway pairings decided once at generation time.
//
// We refer to a specific doorway by (instance id, doorway id within template).
// Doorways that couldn't be paired are recorded as blocked — the renderer
// draws them as walls and the player cannot cross.

export interface RoomInstance {
  id: number;
  template: RoomTemplate;
  // Quest tagging (Phase 14). Most instances have no role. Switch rooms carry a
  // `switchColor` (index into the spray palette) the player presses in sequence;
  // the single exit room's door unlocks once all switches are pressed.
  role?: 'switch' | 'exit';
  switchColor?: number; // ColorIndex (0..5) when role === 'switch'
}

export interface DoorwayRef {
  roomId: number;
  doorwayId: string;
}

export interface Connection {
  a: DoorwayRef;
  b: DoorwayRef;
}

export interface Maze {
  rooms: RoomInstance[];
  connections: Connection[];
  blocked: DoorwayRef[];
  startRoomId: number;
}

export function roomById(maze: Maze, id: number): RoomInstance | undefined {
  return maze.rooms.find((r) => r.id === id);
}

export function doorwayOnRoom(
  inst: RoomInstance,
  doorwayId: string,
): DoorwayDef | undefined {
  return inst.template.doorways.find((d) => d.id === doorwayId);
}

// Find the partner doorway for (roomId, doorwayId), if any. Returns the *other*
// end of the connection.
export function partnerOf(
  maze: Maze,
  roomId: number,
  doorwayId: string,
): DoorwayRef | null {
  for (const c of maze.connections) {
    if (c.a.roomId === roomId && c.a.doorwayId === doorwayId) return c.b;
    if (c.b.roomId === roomId && c.b.doorwayId === doorwayId) return c.a;
  }
  return null;
}

export function isDoorwayOpen(
  maze: Maze,
  roomId: number,
  doorwayId: string,
): boolean {
  return partnerOf(maze, roomId, doorwayId) !== null;
}

// Doorways of a room instance that have a partner (i.e. the player can cross).
export function openDoorwaysFor(maze: Maze, roomId: number): DoorwayDef[] {
  const inst = roomById(maze, roomId);
  if (!inst) return [];
  return inst.template.doorways.filter((d) => isDoorwayOpen(maze, roomId, d.id));
}

export type { DoorSide };
