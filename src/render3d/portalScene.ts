// Portal scene manager. Owns:
//   - one prebuilt THREE.Group per room instance in the active maze (built
//     once at maze generation time, asset rebuilds happen in place)
//   - per-frame computation of the visible set via depth-bounded BFS
//     through doorways, with LOS chain pruning (a candidate doorway at
//     depth N is only entered if the camera-to-doorway line passes
//     through every prior doorway in the chain)
//   - multi-pass render: deepest visible rooms first, each pass renders
//     ONE room with its frustum clip planes set globally on the renderer
//
// Main.ts wires the player's current room id, position, and camera into
// the visible-set computation; this class doesn't know about controls,
// teleport, or collision.

import * as THREE from 'three';

import {
  AssetCache,
  CELL,
  placeDeco,
  placeModule,
  placeWall,
} from '../core3d/scene3d';
import { getEntry } from '../core3d/manifest';
import type { RoomTemplate3D } from '../core3d/roomTemplate3d';
import type { DoorwayDef, DoorSide } from '../core/doorway';
import {
  doorwayOnRoom3D,
  openDoorwaysFor3D,
  partnerOf3D,
  roomById3D,
  type Maze3D,
} from '../core3d/mazeGraph3d';

import {
  clipCameraForPortal,
  clipPlanesFromCamera,
  doorCenter,
  doorRectLocal,
  doorRectWorld,
  lineThroughRect,
  portalLocalTransform,
  sampleRectInterior,
  type DoorRect,
} from './portalGeom';

const FLOOR_COLOR = 0x2c2f38;
// Ceiling height — sits just below the wall tops (~4.15m for Kenney
// modules) so the templated ceiling integrates with the wall trim.
const CEILING_HEIGHT = 4.0;

// Doorway side → placeWall rotation (0=N, 1=E, 2=S, 3=W edge of the cell).
const SIDE_TO_WALL_ROT: Record<DoorSide, 0 | 1 | 2 | 3> = { N: 0, E: 1, S: 2, W: 3 };

// Cells along a doorway's wall (one per width unit; authored doorways are 1).
function doorwayCells3D(room: RoomTemplate3D, d: DoorwayDef): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = [];
  for (let i = 0; i < d.width; i++) {
    switch (d.side) {
      case 'N': cells.push({ x: d.position + i, y: 0 }); break;
      case 'S': cells.push({ x: d.position + i, y: room.height - 1 }); break;
      case 'W': cells.push({ x: 0, y: d.position + i }); break;
      case 'E': cells.push({ x: room.width - 1, y: d.position + i }); break;
    }
  }
  return cells;
}

export interface VisibleRoom {
  roomId: number;
  depth: number;
  transform: THREE.Matrix4;     // world transform applied to the room group
  clipPlanes: THREE.Plane[];    // for depth > 0: 4 portal frustum planes
  chain: DoorRect[];            // world-space rects of every door the line of sight passes through
  // Doorway in this room that brought us here, so we don't recurse back
  // out the same door. null at depth 0.
  enteredVia: string | null;
}

export interface PortalRenderOptions {
  maxDepth: number;
  losSampleN: number;           // per-axis subdivisions when sampling a doorway's opening (3 = 9 samples)
}

export class PortalScene {
  // One group per maze room id. Each group contains the room's modules /
  // walls / decos. Set group.visible = true only during the render pass
  // that targets this group.
  private roomGroups = new Map<number, THREE.Group>();
  private maze: Maze3D | null = null;

  constructor(private worldGroup: THREE.Group, private assets: AssetCache) {}

  // ---------------------------------------------------------------------
  // Maze setup
  // ---------------------------------------------------------------------

  // Tear down previous maze's groups and build a fresh set. Idempotent —
  // called on maze regen and on each assetCache.onAssetLoaded callback so
  // placeholders are replaced by real meshes as GLBs stream in.
  rebuild(maze: Maze3D): void {
    this.maze = maze;
    while (this.worldGroup.children.length > 0) {
      this.worldGroup.remove(this.worldGroup.children[0]!);
    }
    this.roomGroups.clear();
    for (const inst of maze.rooms) {
      // Doorways with no partner in this maze are blocked — seal them so the
      // opening reads as a normal wall (instead of a void the player can walk
      // through). Per-instance, since the same template's doorways pair
      // differently in different instances.
      const blocked = inst.template.doorways.filter((d) => !partnerOf3D(maze, inst.id, d.id));
      const g = this.buildOne(inst.template, blocked);
      g.visible = false;
      g.matrixAutoUpdate = false; // we set .matrix directly each frame
      this.roomGroups.set(inst.id, g);
      this.worldGroup.add(g);
    }
  }

  private buildOne(room: RoomTemplate3D, blocked: DoorwayDef[] = []): THREE.Group {
    const group = new THREE.Group();
    group.userData.roomId = room.id;

    // Floor backdrop so cells without a module placement still register
    // visually instead of revealing the void.
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(room.width * CELL, room.height * CELL),
      new THREE.MeshStandardMaterial({ color: FLOOR_COLOR, roughness: 1 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((room.width * CELL) / 2, -0.01, (room.height * CELL) / 2);
    group.add(floor);

    for (let y = 0; y < room.height; y++) {
      for (let x = 0; x < room.width; x++) {
        for (const p of room.cells[y]![x]!) {
          const e = getEntry(p.entryId);
          if (!e) continue;
          const obj = this.assets.instantiateEntry(e);
          if (e.kind === 'module') placeModule(obj, x, y, p, e);
          else if (e.kind === 'wall') placeWall(obj, x, y, p);
          if (p.tex !== 0 && (room.kit === 'dungeon' || room.kit === 'space')) {
            this.assets.applyTextureVariant(obj, room.kit, p.tex);
          }
          group.add(obj);
        }
      }
    }
    for (const d of room.decos) {
      const e = getEntry(d.entryId);
      if (!e) continue;
      const obj = this.assets.instantiateEntry(e);
      placeDeco(obj, d);
      group.add(obj);
    }

    // Seal blocked doorways with the kit's plain wall, placed on the same cell
    // edge the opening sat on. Tagged kind 'wall' (by instantiateEntry) so the
    // collision pass treats it like any authored wall — the player can't leave.
    const wallEntry = getEntry(`${room.kit}:template-wall`);
    if (wallEntry) {
      for (const d of blocked) {
        for (const cell of doorwayCells3D(room, d)) {
          const obj = this.assets.instantiateEntry(wallEntry);
          placeWall(obj, cell.x, cell.y, { entryId: wallEntry.id, rotation: SIDE_TO_WALL_ROT[d.side], tex: 0 });
          group.add(obj);
        }
      }
    }

    // Ceiling. Kenney's modular kits are authored for top-down view, so
    // most modules have no roof — looking up from inside a room reveals
    // the black void. Tile the room's template-floor module across every
    // cell at CEILING_HEIGHT and flip it upside-down so its textured
    // face points -Y (visible from below).
    const ceilingId = `${room.kit}:template-floor`;
    const ceilingEntry = getEntry(ceilingId);
    if (ceilingEntry) {
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          const obj = this.assets.instantiateEntry(ceilingEntry);
          obj.position.set(x * CELL + CELL / 2, CEILING_HEIGHT, y * CELL + CELL / 2);
          obj.rotation.x = Math.PI;
          obj.userData.kind = 'ceiling'; // skip in collision pass
          group.add(obj);
        }
      }
    }

    return group;
  }

  getRoomGroup(roomId: number): THREE.Group | undefined {
    return this.roomGroups.get(roomId);
  }

  // ---------------------------------------------------------------------
  // Visible set
  // ---------------------------------------------------------------------

  // Compute every room that should be drawn for the current camera, via
  // BFS through doorways. Each entry carries its world transform and the
  // 4 clip planes derived from the doorway it was reached through.
  //
  // LOS rule: a candidate doorway D at depth N is recursed into only if
  // SOME sample point on D is visible from the camera through every door
  // already on the chain. This is the 3D generalization of the 2D
  // line-through-segment test.
  computeVisibleSet(
    cameraPos: THREE.Vector3,
    currentRoomId: number,
    opts: PortalRenderOptions,
  ): VisibleRoom[] {
    if (!this.maze) return [];
    const out: VisibleRoom[] = [];
    const queue: VisibleRoom[] = [{
      roomId: currentRoomId,
      depth: 0,
      transform: new THREE.Matrix4(),
      clipPlanes: [],
      chain: [],
      enteredVia: null,
    }];

    while (queue.length > 0) {
      const vr = queue.shift()!;
      out.push(vr);
      if (vr.depth >= opts.maxDepth) continue;

      const inst = roomById3D(this.maze, vr.roomId);
      if (!inst) continue;

      for (const door of openDoorwaysFor3D(this.maze, vr.roomId)) {
        if (vr.enteredVia === door.id) continue; // don't immediately bounce back
        const worldRect = doorRectWorld(doorRectLocal(inst.template, door), vr.transform);
        // LOS prune. At depth 0 the chain is empty and every doorway is
        // trivially visible; at depth ≥ 1 sample the opening and check
        // that some sample's line from camera crosses every prior rect.
        if (vr.chain.length > 0 && !this.anySampleVisible(cameraPos, worldRect, vr.chain, opts.losSampleN)) continue;

        const partner = partnerOf3D(this.maze, vr.roomId, door.id);
        if (!partner) continue;
        const partnerInst = roomById3D(this.maze, partner.roomId);
        if (!partnerInst) continue;
        const partnerDoor = doorwayOnRoom3D(partnerInst, partner.doorwayId);
        if (!partnerDoor) continue;

        const local = portalLocalTransform(inst.template, door, partnerInst.template, partnerDoor);
        const childTransform = new THREE.Matrix4().multiplyMatrices(vr.transform, local);
        const planes = clipPlanesFromCamera(cameraPos, worldRect);

        queue.push({
          roomId: partner.roomId,
          depth: vr.depth + 1,
          transform: childTransform,
          clipPlanes: planes,
          chain: [...vr.chain, worldRect],
          enteredVia: partner.doorwayId,
        });
      }
    }

    return out;
  }

  private anySampleVisible(
    cam: THREE.Vector3, rect: DoorRect, chain: DoorRect[], n: number,
  ): boolean {
    const losCam = chain.length > 0 ? clipCameraForPortal(cam, chain[0]!) : cam;
    const samples = sampleRectInterior(rect, n);
    sampleLoop: for (const s of samples) {
      for (const r of chain) if (!lineThroughRect(losCam, s, r)) continue sampleLoop;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------

  // Multi-pass render: one pass per visible room. We toggle the target
  // group's visibility on, set its world matrix from the precomputed
  // transform, configure global clipping planes, render, then mask it
  // out again. Deepest-first so the depth buffer ends up holding the
  // nearest values (though depth-test handles ordering regardless).
  //
  // The caller (main.ts) is responsible for renderer.autoClear management
  // and any extra passes (player marker, debug overlay).
  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    visible: VisibleRoom[],
    onBeforePass?: (vr: VisibleRoom) => void,
    onAfterPass?: (vr: VisibleRoom) => void,
  ): void {
    // Hide everything first.
    for (const g of this.roomGroups.values()) g.visible = false;

    // Only render REMOTE rooms here. The player's current room (depth 0)
    // is handled by the caller as a guaranteed final pass — this way a
    // visible-set edge case (LOS bug, race during teleport) can't ever
    // produce a frame where the player's room is missing.
    const sorted = visible
      .filter((v) => v.depth > 0)
      .sort((a, b) => b.depth - a.depth);
    for (const vr of sorted) {
      const g = this.roomGroups.get(vr.roomId);
      if (!g) continue;
      g.matrix.copy(vr.transform);
      // Force matrixWorld recompute every pass: when a group is reused
      // across passes (loops, or just frame-over-frame), three.js can
      // skip the update if matrixWorldNeedsUpdate was already consumed
      // by the previous pass. Calling updateMatrixWorld(true) is
      // belt-and-braces against stale world transforms — and against
      // the "dark frame" flicker where a remote room ended up with a
      // wrong matrix and clip-plane combo, leaving large screen areas
      // uncovered.
      g.updateMatrixWorld(true);
      g.visible = true;
      renderer.clippingPlanes = vr.clipPlanes;
      onBeforePass?.(vr);
      renderer.render(scene, camera);
      onAfterPass?.(vr);
      g.visible = false;
    }
    renderer.clippingPlanes = [];
  }
}
