// Live three.js preview used inside the 3D editor. Renders a room's
// placements as actual meshes, supports texture-variant swap, and exposes
// two camera modes:
//   - 'top'   : orthographic top-down, used for placement
//   - 'orbit' : perspective with OrbitControls, used for read-only preview
//
// Asset loading is lazy + cached. While a GLB hasn't loaded yet, a coloured
// placeholder box stands in. When the load finishes, the scene rebuilds.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import {
  effectiveFootprint,
  type CellPlacement,
  type DecoPlacement,
  type Rotation,
  type RoomTemplate3D,
} from '../core3d/roomTemplate3d';
import {
  getEntry,
  MANIFESTS,
  type KitId,
  type ManifestEntry,
} from '../core3d/manifest';

const CELL = 4;
const ROOM_HEIGHT = 4.5;          // chrome / wall height for visual sizing
const HALF_CELL = CELL / 2;
const CHROME_COLOR = 0x5a6172;
const CHROME_DOOR_COLOR = 0x6ea8ff;
const CHROME_CORNER_COLOR = 0x1a1d23;
const FLOOR_COLOR = 0x2c2f38;
const HOVER_OK = 0x7bc88a;
const HOVER_BAD = 0xd96b6b;
const HOVER_WALL = 0x6ea8ff;
const PLACEHOLDER_COLOR = 0x3a4150;

// Deco bbox outline colors:
//   - default: dim grey-blue so all decos are findable but unobtrusive
//   - hovered: warm yellow so the deco under the cursor pops
//   - selected: bright accent so the active edit target is unambiguous
const DECO_OUTLINE_DEFAULT = 0x6a7180;
const DECO_OUTLINE_HOVER = 0xfac865;
const DECO_OUTLINE_SELECTED = 0x6ea8ff;

// Kenney furniture items are at real meter scale; the modular dungeon /
// space kit uses a 4 m cell that feels like "giant" architecture. Scale
// furniture so a 1.6 m bed reads believably inside the cell.
const FURNITURE_SCALE = 4;

function isFurniture(entryId: string): boolean {
  return entryId.startsWith('furniture:');
}

export type CameraMode = 'top' | 'orbit';

export interface HoverState {
  // World position at which the user is hovering (top-down only).
  worldX: number;
  worldZ: number;
  // The currently-selected palette entry + rotation + tex, if any.
  selected: ManifestEntry | null;
  rotation: Rotation;
  // For modules: whether the placement at this position would be valid.
  valid?: boolean;
}

export interface PreviewCallbacks {
  // Called whenever an async asset load finishes — triggers a rebuild.
  onAssetLoaded?: () => void;
}

export class Preview3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly topCam: THREE.OrthographicCamera;
  readonly orbitCam: THREE.PerspectiveCamera;
  readonly orbitCtrls: OrbitControls;

  private mode: CameraMode = 'top';
  private currentRoom: RoomTemplate3D | null = null;
  private hover: HoverState | null = null;
  private selectedDecoIdx: number | null = null;
  private hoveredDecoIdx: number | null = null;

  private worldGroup = new THREE.Group();
  private chromeGroup = new THREE.Group();
  private hoverGroup = new THREE.Group();
  // Persistent bbox outlines for every deco, recoloured by selection/hover.
  private decoOutlinesGroup = new THREE.Group();

  // Cached prototype scenes (deep-cloned per placement).
  private glbCache = new Map<string, THREE.Group>();
  // Pending GLB load promises so we don't double-fetch.
  private glbPending = new Map<string, Promise<THREE.Group>>();
  // Cached textures by URL (for variant swap).
  private texCache = new Map<string, THREE.Texture>();
  // Per-kit variant textures, lazily loaded.
  private kitVariantTex = new Map<KitId, (THREE.Texture | null)[]>();

  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  constructor(public canvas: HTMLCanvasElement, private callbacks: PreviewCallbacks = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x0c0d11);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.add(this.worldGroup);
    this.scene.add(this.chromeGroup);
    this.scene.add(this.hoverGroup);
    this.scene.add(this.decoOutlinesGroup);

    // Lighting: ambient + one warm key light from above.
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const key = new THREE.DirectionalLight(0xffffff, 0.85);
    key.position.set(10, 40, 8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xa0b0d0, 0.25);
    fill.position.set(-15, 20, -10);
    this.scene.add(fill);

    // Cameras.
    this.topCam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
    this.topCam.up.set(0, 0, -1);
    this.topCam.position.set(0, 60, 0);

    this.orbitCam = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
    this.orbitCam.position.set(15, 25, 35);

    this.orbitCtrls = new OrbitControls(this.orbitCam, canvas);
    this.orbitCtrls.enableDamping = true;
    this.orbitCtrls.enablePan = true;
    this.orbitCtrls.enabled = false;
    this.orbitCtrls.addEventListener('change', () => this.renderOnce());

    // Background animation loop (only ticks the orbit controls; static render
    // when in top-down mode).
    const tick = (): void => {
      if (this.mode === 'orbit') {
        this.orbitCtrls.update();
        this.renderOnce();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  setMode(mode: CameraMode): void {
    this.mode = mode;
    this.orbitCtrls.enabled = mode === 'orbit';
    this.renderOnce();
  }

  getMode(): CameraMode {
    return this.mode;
  }

  setRoom(room: RoomTemplate3D | null): void {
    this.currentRoom = room;
    this.updateCameras();
    this.rebuildScene();
  }

  setHover(hover: HoverState | null): void {
    this.hover = hover;
    this.rebuildHover();
  }

  setSelectedDeco(idx: number | null): void {
    if (this.selectedDecoIdx === idx) return;
    this.selectedDecoIdx = idx;
    this.rebuildDecoOutlines();
  }

  setHoveredDeco(idx: number | null): void {
    if (this.hoveredDecoIdx === idx) return;
    this.hoveredDecoIdx = idx;
    this.rebuildDecoOutlines();
  }

  // AABB hit-test against deco bboxes (with 90° rotation + furniture scale
  // applied). Returns the topmost (last-placed) hit, or -1.
  pickDecoAt(worldX: number, worldZ: number): number {
    const r = this.currentRoom;
    if (!r) return -1;
    for (let i = r.decos.length - 1; i >= 0; i--) {
      const d = r.decos[i]!;
      const e = getEntry(d.entryId);
      if (!e) continue;
      const scale = isFurniture(e.id) ? FURNITURE_SCALE : 1;
      const sx = e.sizeMeters[0] * scale;
      const sz = e.sizeMeters[2] * scale;
      const rot90 = d.rotation % 2 === 1;
      const halfX = (rot90 ? sz : sx) / 2;
      const halfZ = (rot90 ? sx : sz) / 2;
      const cx = d.cellX * CELL + HALF_CELL + d.ox;
      const cz = d.cellY * CELL + HALF_CELL + d.oy;
      if (Math.abs(worldX - cx) <= halfX && Math.abs(worldZ - cz) <= halfZ) return i;
    }
    return -1;
  }

  resize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.updateCameras();
    this.renderOnce();
  }

  renderOnce(): void {
    const cam = this.mode === 'top' ? this.topCam : this.orbitCam;
    this.renderer.render(this.scene, cam);
  }

  // Map a canvas mouse position to world (X, Z) on the floor plane. Only
  // meaningful in top-down mode. Returns null if not in top-down mode.
  //
  // Caller passes CSS-pixel coords from getBoundingClientRect — those, not
  // canvas.width (which is device-pixel scaled by renderer.setPixelRatio),
  // are what's consistent with the click event.
  canvasToWorld(canvasX: number, canvasY: number): { x: number; z: number } | null {
    if (this.mode !== 'top') return null;
    const cam = this.topCam;
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = (canvasX / rect.width) * 2 - 1;
    const ndcY = -((canvasY / rect.height) * 2 - 1);
    const halfWidth = (cam.right - cam.left) / 2;
    const halfHeight = (cam.top - cam.bottom) / 2;
    const worldX = cam.position.x + ndcX * halfWidth;
    const worldZ = cam.position.z - ndcY * halfHeight;
    return { x: worldX, z: worldZ };
  }

  // -------------------------------------------------------------------------
  // Camera setup
  // -------------------------------------------------------------------------

  private updateCameras(): void {
    const r = this.currentRoom;
    const w = r?.width ?? 5;
    const h = r?.height ?? 5;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);

    const roomCenterX = (w * CELL) / 2;
    const roomCenterZ = (h * CELL) / 2;
    // Frame the room + a 1-cell chrome margin on each side; pick the larger
    // dim, then expand to fit aspect.
    const targetH = (h + 2) * CELL;
    const targetW = (w + 2) * CELL;
    const viewHeight = Math.max(targetH, targetW / aspect);
    const viewWidth = viewHeight * aspect;

    this.topCam.left = -viewWidth / 2;
    this.topCam.right = viewWidth / 2;
    this.topCam.top = viewHeight / 2;
    this.topCam.bottom = -viewHeight / 2;
    this.topCam.position.set(roomCenterX, 60, roomCenterZ);
    this.topCam.lookAt(roomCenterX, 0, roomCenterZ);
    this.topCam.updateProjectionMatrix();

    this.orbitCam.aspect = aspect;
    this.orbitCam.updateProjectionMatrix();
    this.orbitCtrls.target.set(roomCenterX, ROOM_HEIGHT / 2, roomCenterZ);
    if (this.orbitCam.position.distanceTo(this.orbitCtrls.target) < 0.5) {
      // Initialize position if it's at zero
      const dist = Math.max(w, h) * CELL * 1.2;
      this.orbitCam.position.set(roomCenterX + dist, dist * 0.8, roomCenterZ + dist);
    }
    this.orbitCtrls.update();
  }

  // -------------------------------------------------------------------------
  // Asset loading (GLB + texture variants)
  // -------------------------------------------------------------------------

  private async loadGLB(url: string): Promise<THREE.Group> {
    const cached = this.glbCache.get(url);
    if (cached) return cached;
    const pending = this.glbPending.get(url);
    if (pending) return pending;
    const promise = new Promise<THREE.Group>((resolve, reject) => {
      this.loader.load(
        url,
        (gltf) => {
          const scene = gltf.scene as THREE.Group;
          // Ensure SRGB on baked textures.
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

  private async loadTextureForKit(kit: KitId, variant: number): Promise<THREE.Texture | null> {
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

  private applyTextureVariant(group: THREE.Group, kit: KitId, variant: number): void {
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
      this.renderOnce();
    });
  }

  // Instantiate a placement: return a Group either holding the cloned GLB
  // (if loaded) or a placeholder box (if still loading). Returns the group
  // so the caller can position it.
  //
  // Furniture-kit items are at real human-meter scale (a bed is 1.6 m wide),
  // but the Kenney modular kits use a "giant" 4 m grid where rooms feel
  // huge. We scale furniture uniformly so a piece reads at a believable
  // size inside the cell rather than ant-sized. FURNITURE_SCALE is the
  // chosen multiplier.
  private instantiateEntry(entry: ManifestEntry): THREE.Group {
    const wrap = new THREE.Group();
    const cached = this.glbCache.get(entry.file);
    if (cached) {
      // Clone materials so a per-placement texture-variant swap (variation-a /
      // variation-b) mutates only this instance's materials. Without this,
      // tex 1/2 modifies the shared cached material and bleeds back into
      // every later tex 0 placement of the same GLB.
      const clone = cached.clone(true);
      clone.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        const m = mesh.material as THREE.Material | THREE.Material[];
        mesh.material = Array.isArray(m) ? m.map((mm) => mm.clone()) : m.clone();
      });
      wrap.add(clone);
    } else {
      // Placeholder box sized to the entry's bbox, while async load runs.
      const size = entry.sizeMeters;
      const placeholder = new THREE.Mesh(
        new THREE.BoxGeometry(size[0], size[1], size[2]),
        new THREE.MeshStandardMaterial({ color: PLACEHOLDER_COLOR, opacity: 0.6, transparent: true }),
      );
      placeholder.position.y = size[1] / 2 + entry.bboxMin[1];
      wrap.add(placeholder);
      void this.loadGLB(entry.file);
    }
    if (entry.id.startsWith('furniture:')) {
      wrap.scale.setScalar(FURNITURE_SCALE);
    }
    return wrap;
  }

  // -------------------------------------------------------------------------
  // Scene building
  // -------------------------------------------------------------------------

  private rebuildScene(): void {
    disposeGroup(this.worldGroup);
    disposeGroup(this.chromeGroup);
    disposeGroup(this.hoverGroup);
    disposeGroup(this.decoOutlinesGroup);

    const r = this.currentRoom;
    if (!r) {
      this.renderOnce();
      return;
    }

    // Interior floor (subtle backdrop in case modules don't cover everything).
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(r.width * CELL, r.height * CELL),
      new THREE.MeshStandardMaterial({ color: FLOOR_COLOR, roughness: 1 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((r.width * CELL) / 2, -0.01, (r.height * CELL) / 2);
    this.worldGroup.add(floor);

    // Grid helper aligned with cells.
    const grid = new THREE.GridHelper(Math.max(r.width, r.height) * CELL, Math.max(r.width, r.height), 0x383d49, 0x383d49);
    grid.position.set((r.width * CELL) / 2, 0.01, (r.height * CELL) / 2);
    this.worldGroup.add(grid);

    // Modules + walls.
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        for (const p of r.cells[y]![x]!) {
          const e = getEntry(p.entryId);
          if (!e) continue;
          const obj = this.instantiateEntry(e);
          if (e.kind === 'module') {
            placeModule(obj, x, y, p, e);
          } else if (e.kind === 'wall') {
            placeWall(obj, x, y, p);
          }
          // Texture variant (skip variant 0 = default).
          if (p.tex !== 0 && (r.kit === 'dungeon' || r.kit === 'space')) {
            this.applyTextureVariant(obj, r.kit, p.tex);
          }
          this.worldGroup.add(obj);
        }
      }
    }

    // Decos.
    r.decos.forEach((d) => {
      const e = getEntry(d.entryId);
      if (!e) return;
      const obj = this.instantiateEntry(e);
      placeDeco(obj, d);
      this.worldGroup.add(obj);
    });

    this.rebuildChrome();
    this.rebuildDecoOutlines();
    this.rebuildHover();
    this.renderOnce();
  }

  private rebuildChrome(): void {
    disposeGroup(this.chromeGroup);
    const r = this.currentRoom;
    if (!r) return;

    const W = r.width;
    const H = r.height;

    // 4 chrome strips around the interior. Each cell of chrome is a
    // CELL × CELL × thin slab at Y = ~0.05 so it sits on the ground plane.
    const chromeMat = new THREE.MeshStandardMaterial({ color: CHROME_COLOR, roughness: 1 });
    const doorMat = new THREE.MeshStandardMaterial({ color: CHROME_DOOR_COLOR, emissive: 0x183a72, roughness: 1 });
    const cornerMat = new THREE.MeshStandardMaterial({ color: CHROME_CORNER_COLOR, roughness: 1 });
    const slabHeight = 0.1;
    const cellGeom = new THREE.BoxGeometry(CELL, slabHeight, CELL);

    const doorAt = (side: 'N' | 'S' | 'E' | 'W', pos: number): boolean => {
      for (const d of r.doorways) {
        if (d.side === side && pos >= d.position && pos < d.position + d.width) return true;
      }
      return false;
    };

    // North strip (z = -CELL .. 0)
    for (let i = 0; i < W; i++) {
      const cell = new THREE.Mesh(cellGeom, doorAt('N', i) ? doorMat : chromeMat);
      cell.position.set(i * CELL + HALF_CELL, slabHeight / 2, -HALF_CELL);
      this.chromeGroup.add(cell);
    }
    // South strip
    for (let i = 0; i < W; i++) {
      const cell = new THREE.Mesh(cellGeom, doorAt('S', i) ? doorMat : chromeMat);
      cell.position.set(i * CELL + HALF_CELL, slabHeight / 2, H * CELL + HALF_CELL);
      this.chromeGroup.add(cell);
    }
    // West strip
    for (let i = 0; i < H; i++) {
      const cell = new THREE.Mesh(cellGeom, doorAt('W', i) ? doorMat : chromeMat);
      cell.position.set(-HALF_CELL, slabHeight / 2, i * CELL + HALF_CELL);
      this.chromeGroup.add(cell);
    }
    // East strip
    for (let i = 0; i < H; i++) {
      const cell = new THREE.Mesh(cellGeom, doorAt('E', i) ? doorMat : chromeMat);
      cell.position.set(W * CELL + HALF_CELL, slabHeight / 2, i * CELL + HALF_CELL);
      this.chromeGroup.add(cell);
    }
    // 4 corners
    const corners: [number, number][] = [
      [-HALF_CELL, -HALF_CELL],
      [W * CELL + HALF_CELL, -HALF_CELL],
      [-HALF_CELL, H * CELL + HALF_CELL],
      [W * CELL + HALF_CELL, H * CELL + HALF_CELL],
    ];
    for (const [cx, cz] of corners) {
      const cell = new THREE.Mesh(cellGeom, cornerMat);
      cell.position.set(cx, slabHeight / 2, cz);
      this.chromeGroup.add(cell);
    }
  }

  private rebuildHover(): void {
    disposeGroup(this.hoverGroup);
    const r = this.currentRoom;
    if (!r || !this.hover) return;
    const h = this.hover;
    if (!h.selected) return;
    if (this.mode !== 'top') return; // hover indicator only in placement mode

    // Find the cell or chrome zone at the hover point.
    const cellX = Math.floor(h.worldX / CELL);
    const cellY = Math.floor(h.worldZ / CELL);
    if (cellX < 0 || cellY < 0 || cellX >= r.width || cellY >= r.height) return;

    const e = h.selected;

    if (e.kind === 'module' && e.footprintCells) {
      const [w, hh] = effectiveFootprint(e.footprintCells, h.rotation);
      const ok = h.valid ?? false;
      const geom = new THREE.BoxGeometry(w * CELL, ROOM_HEIGHT, hh * CELL);
      const edges = new THREE.EdgesGeometry(geom);
      const lines = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: ok ? HOVER_OK : HOVER_BAD, transparent: true, opacity: 0.85 }),
      );
      lines.position.set(
        cellX * CELL + (w * CELL) / 2,
        ROOM_HEIGHT / 2,
        cellY * CELL + (hh * CELL) / 2,
      );
      this.hoverGroup.add(lines);
      geom.dispose();
    } else if (e.kind === 'wall') {
      // Ghost slab on the indicated cell edge.
      const thickness = 0.25;
      const geom = new THREE.BoxGeometry(CELL, ROOM_HEIGHT, thickness);
      const mat = new THREE.MeshStandardMaterial({ color: HOVER_WALL, transparent: true, opacity: 0.5 });
      const ghost = new THREE.Mesh(geom, mat);
      const cx = cellX * CELL + HALF_CELL;
      const cz = cellY * CELL + HALF_CELL;
      switch (h.rotation) {
        case 0: ghost.position.set(cx, ROOM_HEIGHT / 2, cellY * CELL); break;
        case 1: ghost.rotation.y = -Math.PI / 2; ghost.position.set((cellX + 1) * CELL, ROOM_HEIGHT / 2, cz); break;
        case 2: ghost.position.set(cx, ROOM_HEIGHT / 2, (cellY + 1) * CELL); break;
        case 3: ghost.rotation.y = -Math.PI / 2; ghost.position.set(cellX * CELL, ROOM_HEIGHT / 2, cz); break;
      }
      this.hoverGroup.add(ghost);
    } else if (e.kind === 'deco') {
      // Small marker at the exact hover point.
      const geom = new THREE.SphereGeometry(0.3, 12, 8);
      const mat = new THREE.MeshBasicMaterial({ color: HOVER_OK, transparent: true, opacity: 0.6 });
      const marker = new THREE.Mesh(geom, mat);
      marker.position.set(h.worldX, e.defaultHeight + 0.3, h.worldZ);
      this.hoverGroup.add(marker);
    }

    this.renderOnce();
  }

  private rebuildDecoOutlines(): void {
    disposeGroup(this.decoOutlinesGroup);
    const r = this.currentRoom;
    if (!r) return;
    r.decos.forEach((d, idx) => {
      const e = getEntry(d.entryId);
      if (!e) return;
      const scale = isFurniture(e.id) ? FURNITURE_SCALE : 1;
      const sx = e.sizeMeters[0] * scale;
      const sy = e.sizeMeters[1] * scale;
      const sz = e.sizeMeters[2] * scale;
      const isSelected = idx === this.selectedDecoIdx;
      const isHovered = !isSelected && idx === this.hoveredDecoIdx;
      const color = isSelected
        ? DECO_OUTLINE_SELECTED
        : isHovered
        ? DECO_OUTLINE_HOVER
        : DECO_OUTLINE_DEFAULT;
      const opacity = isSelected ? 1 : isHovered ? 0.9 : 0.45;
      const geom = new THREE.BoxGeometry(sx, sy, sz);
      const edges = new THREE.EdgesGeometry(geom);
      const lines = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
      );
      const wx = d.cellX * CELL + HALF_CELL + d.ox;
      const wz = d.cellY * CELL + HALF_CELL + d.oy;
      const wy = d.height + sy / 2 + e.bboxMin[1] * scale;
      lines.position.set(wx, wy, wz);
      lines.rotation.y = -d.rotation * (Math.PI / 2);
      this.decoOutlinesGroup.add(lines);
      geom.dispose();
    });
    this.renderOnce();
  }
}

// ---------------------------------------------------------------------------
// Placement math (module / wall / deco → THREE.Object3D transform)
// ---------------------------------------------------------------------------

function placeModule(obj: THREE.Object3D, x: number, y: number, p: CellPlacement, e: ManifestEntry): void {
  const fp = e.footprintCells ?? [1, 1];
  const [w, h] = effectiveFootprint(fp, p.rotation);
  obj.position.set(x * CELL + (w * CELL) / 2, 0, y * CELL + (h * CELL) / 2);
  obj.rotation.y = -p.rotation * (Math.PI / 2);
}

function placeWall(obj: THREE.Object3D, x: number, y: number, p: CellPlacement): void {
  // Kenney's wall meshes face the −Z direction by default; for a wall on a
  // cell's N edge we want it facing INTO the cell (+Z), so every base
  // rotation gets +π. Long axis of the wall is along X locally.
  const cx = x * CELL + HALF_CELL;
  const cz = y * CELL + HALF_CELL;
  switch (p.rotation) {
    case 0: obj.position.set(cx, 0, y * CELL); obj.rotation.y = Math.PI; break;
    case 1: obj.position.set((x + 1) * CELL, 0, cz); obj.rotation.y = Math.PI / 2; break;
    case 2: obj.position.set(cx, 0, (y + 1) * CELL); obj.rotation.y = 0; break;
    case 3: obj.position.set(x * CELL, 0, cz); obj.rotation.y = -Math.PI / 2; break;
  }
}

function placeDeco(obj: THREE.Object3D, d: DecoPlacement): void {
  obj.position.set(d.cellX * CELL + HALF_CELL + d.ox, d.height, d.cellY * CELL + HALF_CELL + d.oy);
  obj.rotation.y = -d.rotation * (Math.PI / 2);
}

// ---------------------------------------------------------------------------
// Resource disposal — three.js leaks GPU memory if we don't release.
// ---------------------------------------------------------------------------

function disposeGroup(group: THREE.Object3D): void {
  // Remove children, dispose geometries & materials we own (skip GLB clones'
  // shared resources — those live in the cache).
  for (let i = group.children.length - 1; i >= 0; i--) {
    const c = group.children[i]!;
    group.remove(c);
    c.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      // Only dispose meshes that aren't part of a cached GLB (heuristic:
      // disposable if userData.disposable === true). Otherwise leave alone.
      if ((node.userData as { disposable?: boolean }).disposable === true) {
        mesh.geometry.dispose();
        const m = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else m.dispose();
      }
    });
  }
}
