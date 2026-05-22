// Shared 3D scene construction utilities. Used by both the editor's live
// preview and the runtime renderer. Owns GLB + texture caching, per-
// placement material cloning (so texture-variant swaps don't leak across
// instances of the same GLB), and the cell → world placement math for
// modules / walls / decos.
//
// Anything editor-specific (hover, selection, validation chrome) stays out
// of this file — the renderer doesn't want it, and the editor adds it on
// top.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { effectiveFootprint, type CellPlacement, type DecoPlacement } from './roomTemplate3d';
import { MANIFESTS, type KitId, type ManifestEntry } from './manifest';

export const CELL = 4;
export const HALF_CELL = CELL / 2;

// Kenney furniture items ship at real human-meter scale (a bed is ~1.6 m
// wide), but the modular dungeon / space kits use a "giant" 4 m cell where
// rooms feel huge. Scale furniture uniformly so a piece reads at a
// believable size inside a cell rather than ant-sized.
export const FURNITURE_SCALE = 4;

export function isFurniture(entryId: string): boolean {
  return entryId.startsWith('furniture:');
}

const PLACEHOLDER_COLOR = 0x3a4150;

export interface AssetCacheCallbacks {
  // Called whenever an async asset finishes loading. Caller may want to
  // rebuild the scene so a placeholder gets replaced by the real mesh.
  onAssetLoaded?: () => void;
}

export class AssetCache {
  private glbCache = new Map<string, THREE.Group>();
  private glbPending = new Map<string, Promise<THREE.Group>>();
  private texCache = new Map<string, THREE.Texture>();

  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  constructor(private callbacks: AssetCacheCallbacks = {}) {}

  async loadGLB(url: string): Promise<THREE.Group> {
    const cached = this.glbCache.get(url);
    if (cached) return cached;
    const pending = this.glbPending.get(url);
    if (pending) return pending;
    const promise = new Promise<THREE.Group>((resolve, reject) => {
      this.loader.load(
        url,
        (gltf) => {
          const scene = gltf.scene as THREE.Group;
          scene.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const m = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[];
              const fix = (mm: THREE.Material): void => {
                const map = (mm as THREE.MeshStandardMaterial).map;
                if (map) map.colorSpace = THREE.SRGBColorSpace;
              };
              if (Array.isArray(m)) m.forEach(fix);
              else fix(m);
            }
          });
          this.glbCache.set(url, scene);
          this.glbPending.delete(url);
          resolve(scene);
        },
        undefined,
        (err) => {
          this.glbPending.delete(url);
          reject(err as Error);
        },
      );
    });
    this.glbPending.set(url, promise);
    promise.then(() => this.callbacks.onAssetLoaded?.()).catch(() => {});
    return promise;
  }

  async loadTextureForKit(kit: KitId, variant: number): Promise<THREE.Texture | null> {
    const kitManifest = MANIFESTS[kit];
    const variants = kitManifest.textureVariants;
    if (!variants) return null;
    const url = variants[variant];
    if (!url) return null;
    const cached = this.texCache.get(url);
    if (cached) return cached;
    return new Promise<THREE.Texture | null>((resolve) => {
      this.texLoader.load(
        url,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.flipY = false;
          this.texCache.set(url, tex);
          this.callbacks.onAssetLoaded?.();
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    });
  }

  applyTextureVariant(group: THREE.Group, kit: KitId, variant: number): void {
    if (variant === 0) return; // colormap = default GLB texture
    void this.loadTextureForKit(kit, variant).then((tex) => {
      if (!tex) return;
      group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[];
          const apply = (mm: THREE.Material): void => {
            const std = mm as THREE.MeshStandardMaterial;
            if (std.map) std.map = tex;
            mm.needsUpdate = true;
          };
          if (Array.isArray(m)) m.forEach(apply);
          else apply(m);
        }
      });
    });
  }

  // Instantiate a placement: return a wrap Group either holding the cloned
  // GLB (if loaded) or a placeholder box (if still loading). Caller positions
  // the returned group via the placeX helpers below.
  //
  // Materials are cloned per placement so applyTextureVariant doesn't mutate
  // the shared cached material — without this, tex 1/2 placements would
  // leak the variant texture into every later tex 0 placement of the same
  // GLB.
  //
  // The wrap and any placeholder mesh are tagged with userData so a
  // downstream consumer (e.g. the runtime renderer's collision system) can
  // filter by kind without re-resolving the entryId.
  instantiateEntry(entry: ManifestEntry): THREE.Group {
    const wrap = new THREE.Group();
    wrap.userData.kind = entry.kind;
    wrap.userData.entryId = entry.id;
    const cached = this.glbCache.get(entry.file);
    if (cached) {
      const clone = cached.clone(true);
      clone.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        const m = mesh.material as THREE.Material | THREE.Material[];
        mesh.material = Array.isArray(m) ? m.map((mm) => mm.clone()) : m.clone();
      });
      wrap.add(clone);
    } else {
      const size = entry.sizeMeters;
      const placeholder = new THREE.Mesh(
        new THREE.BoxGeometry(size[0], size[1], size[2]),
        new THREE.MeshStandardMaterial({ color: PLACEHOLDER_COLOR, opacity: 0.6, transparent: true }),
      );
      placeholder.position.y = size[1] / 2 + entry.bboxMin[1];
      placeholder.userData.placeholder = true;
      wrap.add(placeholder);
      void this.loadGLB(entry.file);
    }
    if (isFurniture(entry.id)) {
      wrap.scale.setScalar(FURNITURE_SCALE);
    }
    return wrap;
  }
}

// ---------------------------------------------------------------------------
// Placement math: cell-coords + rotation → world-space transform.
// ---------------------------------------------------------------------------

export function placeModule(obj: THREE.Object3D, x: number, y: number, p: CellPlacement, e: ManifestEntry): void {
  const fp = e.footprintCells ?? [1, 1];
  const [w, h] = effectiveFootprint(fp, p.rotation);
  obj.position.set(x * CELL + (w * CELL) / 2, 0, y * CELL + (h * CELL) / 2);
  obj.rotation.y = -p.rotation * (Math.PI / 2);
}

export function placeWall(obj: THREE.Object3D, x: number, y: number, p: CellPlacement): void {
  // Kenney's wall meshes face -Z by default; for a wall on a cell's N edge
  // we want it facing INTO the cell (+Z), so every base rotation gets +π.
  // The long axis of the wall is along X locally.
  const cx = x * CELL + HALF_CELL;
  const cz = y * CELL + HALF_CELL;
  switch (p.rotation) {
    case 0: obj.position.set(cx, 0, y * CELL); obj.rotation.y = Math.PI; break;
    case 1: obj.position.set((x + 1) * CELL, 0, cz); obj.rotation.y = Math.PI / 2; break;
    case 2: obj.position.set(cx, 0, (y + 1) * CELL); obj.rotation.y = 0; break;
    case 3: obj.position.set(x * CELL, 0, cz); obj.rotation.y = -Math.PI / 2; break;
  }
}

export function placeDeco(obj: THREE.Object3D, d: DecoPlacement): void {
  obj.position.set(d.cellX * CELL + HALF_CELL + d.ox, d.height, d.cellY * CELL + HALF_CELL + d.oy);
  obj.rotation.y = -d.rotation * (Math.PI / 2);
}
