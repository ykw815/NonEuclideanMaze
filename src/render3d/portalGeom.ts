// Pure geometry helpers for the 3D portal renderer. No three.js scene
// state — just math on Vector3 / Matrix4 / Plane. Tested behaviours:
//
//   - cell-coords doorway → local-space rectangle (origin + 2 axes + normal)
//   - parent doorway × child doorway → child's world transform that
//     aligns the two openings (rotation around Y + translation)
//   - LOS check: does a line p1→p2 actually pass through a doorway rect?
//   - 4 clip planes from camera + a world-space doorway rect, with
//     normals pointing INTO the visible frustum so material.clippingPlanes
//     keeps only those pixels

import * as THREE from 'three';

import { CELL } from '../core3d/scene3d';
import type { RoomTemplate3D } from '../core3d/roomTemplate3d';
import type { DoorSide, DoorwayDef } from '../core/doorway';

// Wall height used as the "ceiling" of a doorway rectangle. Matches what
// the renderer uses for visual sizing; values larger than this just waste
// frustum volume but are harmless.
export const DOORWAY_HEIGHT = 4.0;

// When the camera sits on (or just outside) a doorway plane, the four
// clip planes through camera + door edges become degenerate and the remote
// room pass clips everything — a dark void in the opening. Match the 2D
// renderer's FRUSTUM_APEX_EPS: nudge the clip apex this far into the room
// interior along the doorway normal before building planes.
export const CLIP_APEX_EPS = 0.05;

// Angle around +Y, measured so a vector (cos θ, 0, -sin θ) — the result of
// rotating (1, 0, 0) by `THREE.Matrix4.makeRotationY(θ)` — lands at that
// angle. So +X ⇒ 0, -Z ⇒ π/2, -X ⇒ π, +Z ⇒ -π/2.
export const SIDE_OUTWARD_ANGLE: Record<DoorSide, number> = {
  N: Math.PI / 2,    // -Z
  S: -Math.PI / 2,   // +Z
  W: Math.PI,        // -X
  E: 0,              // +X
};

export const SIDE_INWARD_ANGLE: Record<DoorSide, number> = {
  N: -Math.PI / 2,   // +Z
  S: Math.PI / 2,    // -Z
  W: 0,              // +X
  E: Math.PI,        // -X
};

// Unit vectors for each side's outward direction.
export const SIDE_OUTWARD_VEC: Record<DoorSide, THREE.Vector3> = {
  N: new THREE.Vector3(0, 0, -1),
  S: new THREE.Vector3(0, 0, 1),
  W: new THREE.Vector3(-1, 0, 0),
  E: new THREE.Vector3(1, 0, 0),
};

// A doorway rectangle in some coordinate frame: pick the bottom corner
// that's on the "left" when looking out through the doorway, then two
// vectors that span the opening (uAxis = width along the wall, vAxis =
// vertical). `outward` is the unit normal pointing away from the room
// interior.
export interface DoorRect {
  origin: THREE.Vector3;
  uAxis: THREE.Vector3;
  vAxis: THREE.Vector3;
  outward: THREE.Vector3;
}

export function doorRectLocal(room: RoomTemplate3D, door: DoorwayDef): DoorRect {
  const W = room.width * CELL;
  const H = room.height * CELL;
  const along0 = door.position * CELL;
  const along1 = (door.position + door.width) * CELL;
  switch (door.side) {
    case 'N': return {
      origin: new THREE.Vector3(along0, 0, 0),
      uAxis:  new THREE.Vector3(along1 - along0, 0, 0),
      vAxis:  new THREE.Vector3(0, DOORWAY_HEIGHT, 0),
      outward: new THREE.Vector3(0, 0, -1),
    };
    case 'S': return {
      origin: new THREE.Vector3(along0, 0, H),
      uAxis:  new THREE.Vector3(along1 - along0, 0, 0),
      vAxis:  new THREE.Vector3(0, DOORWAY_HEIGHT, 0),
      outward: new THREE.Vector3(0, 0, 1),
    };
    case 'W': return {
      origin: new THREE.Vector3(0, 0, along0),
      uAxis:  new THREE.Vector3(0, 0, along1 - along0),
      vAxis:  new THREE.Vector3(0, DOORWAY_HEIGHT, 0),
      outward: new THREE.Vector3(-1, 0, 0),
    };
    case 'E': return {
      origin: new THREE.Vector3(W, 0, along0),
      uAxis:  new THREE.Vector3(0, 0, along1 - along0),
      vAxis:  new THREE.Vector3(0, DOORWAY_HEIGHT, 0),
      outward: new THREE.Vector3(1, 0, 0),
    };
  }
}

// Apply a world transform to a local-space DoorRect. The transform is a
// rotation around Y plus a translation in XZ — no scaling, no shearing —
// so directions just rotate.
export function doorRectWorld(local: DoorRect, world: THREE.Matrix4): DoorRect {
  const r = new THREE.Matrix4().extractRotation(world);
  return {
    origin: local.origin.clone().applyMatrix4(world),
    uAxis:  local.uAxis.clone().applyMatrix4(r),
    vAxis:  local.vAxis.clone().applyMatrix4(r),
    outward: local.outward.clone().applyMatrix4(r).normalize(),
  };
}

export function doorCenter(rect: DoorRect): THREE.Vector3 {
  return rect.origin.clone()
    .addScaledVector(rect.uAxis, 0.5)
    .addScaledVector(rect.vAxis, 0.5);
}

// Build the matrix that places `child` in the parent's world frame so
// child's doorway aligns with parent's doorway. The math:
//   1. Move child so its door centre is at the origin
//   2. Rotate around Y by θ = parent_inward − child_outward (so child's
//      outward direction post-rotation = parent's inward direction)
//   3. Translate so the door centre lands on parent's door centre
//
// In matrix form: T(parentCenter) · R(θ) · T(−childCenter).
export function portalLocalTransform(
  parentRoom: RoomTemplate3D, parentDoor: DoorwayDef,
  childRoom: RoomTemplate3D, childDoor: DoorwayDef,
): THREE.Matrix4 {
  const theta = SIDE_INWARD_ANGLE[parentDoor.side] - SIDE_OUTWARD_ANGLE[childDoor.side];
  const pc = doorCenter(doorRectLocal(parentRoom, parentDoor));
  const cc = doorCenter(doorRectLocal(childRoom, childDoor));

  const m = new THREE.Matrix4().makeTranslation(pc.x, 0, pc.z);
  m.multiply(new THREE.Matrix4().makeRotationY(theta));
  m.multiply(new THREE.Matrix4().makeTranslation(-cc.x, 0, -cc.z));
  return m;
}

// Test whether the line segment p1 → p2 passes through the doorway rect.
// Used during LOS chain pruning: a candidate doorway at depth N is only
// visible if the camera-to-doorway line crosses *every* doorway rect on
// the chain back to the player's room. Returns true if the line crosses
// the rect's plane within both the [0, 1] segment range and the rect's
// bounds.
export function lineThroughRect(
  p1: THREE.Vector3, p2: THREE.Vector3, rect: DoorRect,
): boolean {
  const dir = _tmpDir.subVectors(p2, p1);
  const denom = rect.outward.dot(dir);
  if (Math.abs(denom) < 1e-6) return false;
  const t = rect.outward.dot(_tmpV1.subVectors(rect.origin, p1)) / denom;
  if (t < 0 || t > 1) return false;
  const hit = _tmpHit.copy(dir).multiplyScalar(t).add(p1);
  const local = _tmpLocal.subVectors(hit, rect.origin);
  const u = local.dot(rect.uAxis) / rect.uAxis.lengthSq();
  const v = local.dot(rect.vAxis) / rect.vAxis.lengthSq();
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

// Sample a grid of points just inside the doorway opening (offset toward
// the candidate room's interior). For LOS pruning we test if ANY sample
// is visible through every prior rect in the chain — if even one sample
// gets through, the rest of the room behind the doorway is at least
// partially visible and worth recursing into.
export function sampleRectInterior(rect: DoorRect, n = 3): THREE.Vector3[] {
  const samples: THREE.Vector3[] = [];
  const margin = 0.05; // step inset from the doorway edges so samples
                      // don't sit exactly on a chained doorway's plane
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    for (let j = 0; j < n; j++) {
      const v = (j + 0.5) / n;
      const p = rect.origin.clone()
        .addScaledVector(rect.uAxis, u * (1 - 2 * margin) + margin)
        .addScaledVector(rect.vAxis, v * (1 - 2 * margin) + margin);
      samples.push(p);
    }
  }
  return samples;
}

// Compose 4 clipping planes from the camera position and a world-space
// doorway rect. Each plane passes through the camera and one edge of the
// rect; normals point INTO the visible frustum so a point P inside
// satisfies `normal · P + constant > 0` (which is what
// material.clippingPlanes wants to keep).
//
// Edge order is fixed (CCW when viewed from outside the doorway), and we
// flip the sign so the normal points toward the rect's centre — that
// disambiguates which side of each plane is "in".
export function clipPlanesFromCamera(camera: THREE.Vector3, rect: DoorRect): THREE.Plane[] {
  const apex = clipCameraForPortal(camera, rect);
  const c0 = rect.origin.clone();
  const c1 = rect.origin.clone().add(rect.uAxis);
  const c2 = rect.origin.clone().add(rect.uAxis).add(rect.vAxis);
  const c3 = rect.origin.clone().add(rect.vAxis);
  const centre = doorCenter(rect);

  return [
    planeThroughCameraEdge(apex, c0, c1, centre),
    planeThroughCameraEdge(apex, c1, c2, centre),
    planeThroughCameraEdge(apex, c2, c3, centre),
    planeThroughCameraEdge(apex, c3, c0, centre),
  ];
}

// Push the clip apex at least CLIP_APEX_EPS into the room interior (the
// side opposite `rect.outward`) so portal frustum planes stay non-degenerate
// when the player stands in a doorway or straddles the plane mid-crossing.
export function clipCameraForPortal(
  camera: THREE.Vector3,
  rect: DoorRect,
  eps = CLIP_APEX_EPS,
): THREE.Vector3 {
  _clipCam.copy(camera);
  const dist = rect.outward.dot(_tmpV1.subVectors(_clipCam, rect.origin));
  if (dist > -eps) {
    _clipCam.addScaledVector(rect.outward, -eps - dist);
  }
  return _clipCam;
}

function planeThroughCameraEdge(
  cam: THREE.Vector3, e1: THREE.Vector3, e2: THREE.Vector3, towards: THREE.Vector3,
): THREE.Plane {
  const v1 = _tmpV1.subVectors(e1, cam);
  const v2 = _tmpV2.subVectors(e2, cam);
  const normal = new THREE.Vector3().crossVectors(v1, v2).normalize();
  const plane = new THREE.Plane(normal, -normal.dot(cam));
  // Flip if the "towards" reference point isn't on the positive side.
  if (plane.distanceToPoint(towards) < 0) {
    plane.normal.negate();
    plane.constant = -plane.constant;
  }
  return plane;
}

// Scratch vectors. Reused across calls to keep allocations off the hot
// path. The helpers above always read-then-write before any sub-call uses
// the same scratch, so re-entrancy isn't a concern.
const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _tmpHit = new THREE.Vector3();
const _tmpLocal = new THREE.Vector3();
const _clipCam = new THREE.Vector3();
