// Maze graph for the 3D renderer. Mirrors src/core/mazeGraph.ts in shape —
// nodes are room instances, edges are 1-to-1 doorway pairings — but typed
// against RoomTemplate3D. The 3D variant has no NESW constraint (the
// generator pairs any doorway with any other), but the data structure is
// identical: the renderer doesn't care how the connections were built.
//
// Doorway IDs are unique within a template, and a (roomId, doorwayId)
// pair uniquely identifies a doorway instance in the maze.

import type { RoomTemplate3D } from './roomTemplate3d';
import type { DoorwayDef } from '../core/doorway';

export interface RoomInstance3D {
  id: number;
  template: RoomTemplate3D;
  // Quest tagging (Phase 15). Unlike 2D, 3D has no special room templates — the
  // generator tags random existing instances post-generation and the renderer
  // drops procedural markers (glowing pillar / gate) at the room center.
  role?: 'switch' | 'exit';
  switchColor?: number; // ColorIndex (0..5) when role === 'switch'
}

export interface DoorwayRef3D {
  roomId: number;
  doorwayId: string;
}

export interface Connection3D {
  a: DoorwayRef3D;
  b: DoorwayRef3D;
}

export interface Maze3D {
  rooms: RoomInstance3D[];
  connections: Connection3D[];
  blocked: DoorwayRef3D[];
  startRoomId: number;
}

export function roomById3D(maze: Maze3D, id: number): RoomInstance3D | undefined {
  return maze.rooms.find((r) => r.id === id);
}

export function doorwayOnRoom3D(inst: RoomInstance3D, doorwayId: string): DoorwayDef | undefined {
  return inst.template.doorways.find((d) => d.id === doorwayId);
}

export function partnerOf3D(maze: Maze3D, roomId: number, doorwayId: string): DoorwayRef3D | null {
  for (const c of maze.connections) {
    if (c.a.roomId === roomId && c.a.doorwayId === doorwayId) return c.b;
    if (c.b.roomId === roomId && c.b.doorwayId === doorwayId) return c.a;
  }
  return null;
}

export function isDoorwayOpen3D(maze: Maze3D, roomId: number, doorwayId: string): boolean {
  return partnerOf3D(maze, roomId, doorwayId) !== null;
}

export function openDoorwaysFor3D(maze: Maze3D, roomId: number): DoorwayDef[] {
  const inst = roomById3D(maze, roomId);
  if (!inst) return [];
  return inst.template.doorways.filter((d) => isDoorwayOpen3D(maze, roomId, d.id));
}
