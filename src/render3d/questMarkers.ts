// Procedural quest markers for the 3D renderer (Phase 15). The kits have no
// button/lever/door prop, so switches and the exit are drawn as simple unlit
// primitives at the tagged room's center cell:
//   - switch: a half-transparent glowing cylinder tinted to its palette color
//             (dims when pressed)
//   - exit:   a solid ring/gate, dark grey (locked) → white (unlocked)
// Each marker is a child of the room's THREE.Group, so it rides the per-pass
// portal/loop transform exactly like spray marks — even visible through doorways
// — and is re-created after every scene rebuild from the live quest state.
//
// Unlit (MeshBasicMaterial, toneMapped:false) so the color reads identically no
// matter what portal rotation the room is drawn at, matching the renderer's
// rotation-invariant lighting choice.

import * as THREE from 'three';

import { SPRAY_COLORS, type ColorIndex } from '../core/spray';

const MARKER_NAME = 'questMarker';

export interface MarkerSpec {
  role: 'switch' | 'exit';
  color: ColorIndex; // switch color; ignored for exit
  on: boolean;       // switch pressed / exit unlocked
}

export class QuestMarkers {
  // Shared geometry — small fixed set, reused across all rooms.
  private switchGeo = new THREE.CylinderGeometry(0.5, 0.5, 1.6, 20);
  private exitGeo = new THREE.TorusGeometry(1.4, 0.22, 12, 32);
  private _col = new THREE.Color();

  // Replace the room group's marker. `spec` null removes it. `cx/cz` are the
  // room-center in the group's LOCAL frame (meters).
  apply(group: THREE.Group, spec: MarkerSpec | null, cx: number, cz: number): void {
    const old = group.getObjectByName(MARKER_NAME) as THREE.Mesh | undefined;
    if (old) {
      group.remove(old);
      (old.material as THREE.Material).dispose();
    }
    if (!spec) return;

    let mesh: THREE.Mesh;
    if (spec.role === 'switch') {
      this._col.set(SPRAY_COLORS[spec.color]);
      if (spec.on) this._col.multiplyScalar(0.28); // dimmed once pressed
      // Half-transparent so the player can see past it / walk through it.
      const mat = new THREE.MeshBasicMaterial({
        color: this._col.getHex(),
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        toneMapped: false,
      });
      mesh = new THREE.Mesh(this.switchGeo, mat);
      mesh.position.set(cx, 0.8, cz);
    } else {
      // Solid gate: dark grey (locked) → white (unlocked). Grey/white reads as
      // "closed vs open" without the red/green ambiguity.
      const mat = new THREE.MeshBasicMaterial({
        color: spec.on ? 0xffffff : 0x444444,
        toneMapped: false,
      });
      mesh = new THREE.Mesh(this.exitGeo, mat);
      mesh.position.set(cx, 1.5, cz);
    }
    mesh.name = MARKER_NAME;
    mesh.userData.questMarker = true; // excluded from collision + spray raycast.
    mesh.frustumCulled = false;       // group matrix is swapped per portal pass.
    group.add(mesh);
  }
}
