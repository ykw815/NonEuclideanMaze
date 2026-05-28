// 3D spray marks. Each room instance's marks are drawn as a single
// THREE.InstancedMesh of camera-agnostic quads attached as a child of that
// room's group — so they ride the group's per-pass portal/loop transform for
// free, exactly like the room geometry. One draw call per room regardless of
// mark count, so "too many marks" never multiplies draw calls across the
// portal multi-pass (the reason we use instancing instead of DecalGeometry).

import * as THREE from 'three';

import { SPRAY_COLORS, type Mark3D } from '../core/spray';

const MARK_SIZE = 0.35;    // meters — a readable dot on a 4 m cell.
// Push the quad off the surface so it survives the depth test. The world-space
// normal gap is the primary lever: it's a real geometric separation, so even
// at glancing view angles (looking across the floor near the player) it still
// projects to a usable depth difference. polygonOffset adds a slope-scaled
// nudge on top for the face-on/far cases. A too-small gap leaves a "distance
// line" near the player where floor marks vanish and the line slides as you
// turn the camera — 0.15 m is invisible on a 4 m cell but clears the test at
// every angle we hit in practice.
const MARK_OFFSET = 0.15;
const MARKS_NAME = 'sprayMarks';

// Soft radial alpha texture (white center → black edge). Used as alphaMap; the
// quad's RGB comes from the per-instance color, so one texture serves all 6.
function makeSprayTexture(): THREE.Texture {
  const s = 64;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.55, '#ffffff');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

export class SprayMarksRenderer {
  private geo = new THREE.PlaneGeometry(MARK_SIZE, MARK_SIZE);
  private mat: THREE.MeshBasicMaterial;

  // Scratch.
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _pos = new THREE.Vector3();
  private _nrm = new THREE.Vector3();
  private _col = new THREE.Color();
  private readonly _quadNormal = new THREE.Vector3(0, 0, 1); // PlaneGeometry faces +Z.
  private readonly _unitScale = new THREE.Vector3(1, 1, 1);

  constructor() {
    this.mat = new THREE.MeshBasicMaterial({
      alphaMap: makeSprayTexture(),
      transparent: true,
      depthWrite: false,      // overlapping marks blend instead of fighting.
      side: THREE.DoubleSide,
      polygonOffset: true,    // bias toward the camera so it sits on the surface.
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -20,
      toneMapped: false,
    });
  }

  // Replace the room group's marks with a fresh InstancedMesh built from
  // `marks`. Called on spray and after every scene rebuild (asset streaming
  // recreates the groups, dropping the old mesh but not the mark data).
  apply(group: THREE.Group, marks: readonly Mark3D[] | undefined): void {
    const old = group.getObjectByName(MARKS_NAME);
    if (old) {
      group.remove(old);
      (old as THREE.InstancedMesh).dispose();
    }
    if (!marks || marks.length === 0) return;

    const im = new THREE.InstancedMesh(this.geo, this.mat, marks.length);
    im.name = MARKS_NAME;
    im.userData.sprayMarks = true; // excluded from collision + spray raycast.
    im.frustumCulled = false;      // group matrix is swapped per portal pass.

    for (let i = 0; i < marks.length; i++) {
      const mk = marks[i]!;
      this._nrm.set(mk.nx, mk.ny, mk.nz).normalize();
      this._q.setFromUnitVectors(this._quadNormal, this._nrm);
      this._pos.set(mk.x, mk.y, mk.z).addScaledVector(this._nrm, MARK_OFFSET);
      this._m.compose(this._pos, this._q, this._unitScale);
      im.setMatrixAt(i, this._m);
      im.setColorAt(i, this._col.set(SPRAY_COLORS[mk.color]));
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;

    group.add(im);
  }
}
