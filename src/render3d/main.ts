// Phase 9 baseline 3D renderer. Loads a single authored room from /api/rooms3d
// and renders it with three.js. FPS controls (pointer-lock + WASD + mouse
// look, Shift to sprint), wall-AABB collision, Butter Robot player model,
// and a Ctrl+Shift+D toggle for an overhead debug camera.
//
// No portals / no multi-room yet — that's Phases 10 and 11. The goal here
// is to walk around one authored 3D room and judge "does this feel right
// in first-person?" before investing in the harder rendering bits.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from 'three-mesh-bvh';

import { AssetCache, CELL } from '../core3d/scene3d';
import { loadRoom3D, loadRoom3DList } from '../core3d/room3dLoader';
import type { RoomTemplate3D } from '../core3d/roomTemplate3d';
import {
  generateMaze3D,
  assignQuestRoles,
  mulberry32,
  type GenerateResult3D,
} from '../core3d/generator3d';
import {
  doorwayOnRoom3D,
  openDoorwaysFor3D,
  partnerOf3D,
  roomById3D,
  type Maze3D,
} from '../core3d/mazeGraph3d';
import type { DoorwayDef } from '../core/doorway';
import { PortalScene, type VisibleRoom } from './portalScene';
import { portalLocalTransform, lineThroughRect } from './portalGeom';
import { SprayLayer3D, SPRAY_COLORS, SPRAY_COLOR_COUNT, type ColorIndex } from '../core/spray';
import { SprayMarksRenderer } from './sprayMarks';
import { Quest, type SwitchInfo, type QuestMazeView } from '../core/quest';
import { QuestMarkers, type MarkerSpec } from './questMarkers';
import { baseUrl } from '../core/baseUrl';

// Plug three-mesh-bvh into three.js. Mesh.raycast becomes BVH-accelerated;
// BufferGeometry gets computeBoundsTree()/disposeBoundsTree() so we can
// build BVHs on the module + wall geometries for fast capsule-vs-mesh
// collision.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

const EYE_HEIGHT = 1.6;     // meters
const PLAYER_RADIUS = 0.4;  // meters
const WALK_SPEED = 6;       // m/s (uniform — no sprint, for honest quest timers)
const MOUSE_SENS = 0.0022;  // radians per CSS pixel of mouse movement
const PITCH_LIMIT = Math.PI / 2 - 0.01;

const FOV = 70;
const NEAR = 0.05;
const FAR = 500;
const ROBOT_URL = baseUrl('Butter Robot.glb');

// Visibility layers — main camera ignores layer 1 (player model), debug
// camera sees it. Self-in-loop passes temporarily enable layer 1 on the
// FPS camera so the robot model appears inside a portal that loops back
// to the player's own room.
const LAYER_PLAYER = 1;

// How far the spray-can reaches (meters). Sized to span the largest authored
// room (5×5 cells = 20 m sides, ~28 m diagonal) so far corners are reachable.
// Since v1 raycasts only the player's current room group, the ray can't reach
// other rooms regardless — this cap just bounds the aim, not cross-room bleed.
const SPRAY_MAX_DIST = 30;

// Portal recursion bound. Depth N means the player sees through up to N
// chained doorways. 4 is plenty for a sense of "this maze is weird"
// without spending too many render passes per frame.
const MAX_PORTAL_DEPTH = 5;
// Per-axis subdivisions when sampling a candidate doorway for LOS
// pruning. 3 = 9 samples (3×3 grid) — generous enough that thin slivers
// of visibility still trigger recursion.
const LOS_SAMPLE_N = 3;

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const $canvas = $<HTMLCanvasElement>('canvas');
const $status = $<HTMLSpanElement>('status');
const $mazeN = $<HTMLInputElement>('maze-n');
const $btnRegen = $<HTMLButtonElement>('btn-regen');
const $overlayLock = $<HTMLDivElement>('overlay-lock');

// ---------------------------------------------------------------------------
// three.js setup
// ---------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ canvas: $canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x0c0d11);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Portal rendering uses material.clippingPlanes (set globally via
// renderer.clippingPlanes per pass) to restrict each remote room to the
// doorway frustum it's visible through.
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0c0d11, 30, 80);

// Rotation-invariant lighting (around the Y axis). Directional lights
// shift the visual shading every time a room is rendered at a rotated
// portal transform — same wall, different perceived colour. A hemisphere
// light only depends on the surface's Y-normal, so a wall rotated 90°
// around Y still picks up the same amount of "sky" vs "ground" light.
// Result: a room looks identical whether it's the player's current room
// or a portal-render of itself in a loop.
scene.add(new THREE.AmbientLight(0xffffff, 0.55));
scene.add(new THREE.HemisphereLight(0xcfd7e0, 0x2a2e36, 0.9));

// First-person camera. Position represents the eye, not the feet.
const fpsCam = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
fpsCam.rotation.order = 'YXZ';

// Debug top-down camera (orthographic, looking straight down).
const debugCam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
debugCam.up.set(0, 0, -1);
debugCam.position.set(0, 60, 0);
// Debug cam sees both world layer (0, default) and player layer (1) so the
// robot model is visible from above.
debugCam.layers.enable(LAYER_PLAYER);

let usingDebugCam = false;

// World container — every visible thing lives here.
const worldGroup = new THREE.Group();
scene.add(worldGroup);

// Debug overlay group — only shown while the top-down camera is active.
// We hide worldGroup at the same time so the schematic isn't competing
// with the GLBs.
const debugGroup = new THREE.Group();
debugGroup.visible = false;
scene.add(debugGroup);

// Player marker (a disc + facing arrow) — lives inside debugGroup and is
// repositioned each frame from player.position / player.yaw.
const playerMarker = (() => {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(PLAYER_RADIUS, 24),
    new THREE.MeshBasicMaterial({ color: 0xfac865 }),
  );
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.05;
  g.add(disc);
  // Facing arrow: long thin triangle laid flat, pointing −Z so it agrees
  // with the FPS camera's default forward.
  const shape = new THREE.Shape();
  shape.moveTo(-0.18, 0);
  shape.lineTo(0.18, 0);
  shape.lineTo(0, -0.9);
  shape.lineTo(-0.18, 0);
  const arrow = new THREE.Mesh(
    new THREE.ShapeGeometry(shape),
    new THREE.MeshBasicMaterial({ color: 0xfac865 }),
  );
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.y = 0.06;
  g.add(arrow);
  return g;
})();
debugGroup.add(playerMarker);

function syncPlayerMarker(): void {
  playerMarker.position.x = player.position.x;
  playerMarker.position.z = player.position.z;
  playerMarker.rotation.y = player.yaw;
}

// ---------------------------------------------------------------------------
// Collision — BVH-accelerated raycasts against module + wall meshes.
//
// Approach: treat the player as an upright cylinder. For a desired axis-
// aligned motion (dx, dz), cast 3 horizontal rays (left edge / center /
// right edge of the cylinder) at 3 vertical heights (ankle, hip, head) in
// the motion direction. If any ray hits before `len + radius`, the move
// is rejected for that axis. Per-axis testing lets the player slide along
// a wall when moving diagonally into it.
//
// Decos are intentionally pass-through (filtered out via userData.kind).
// Placeholder boxes (used while a GLB is still loading) are also filtered
// so they don't form temporary walls at the room's edges.
// ---------------------------------------------------------------------------

const raycaster = new THREE.Raycaster();
let solidMeshes: THREE.Mesh[] = [];

const COLLIDE_HEIGHTS = [0.25, 0.9, 1.5];
const SAFETY_MARGIN = 0.02;

function isSolid(wrap: THREE.Object3D): boolean {
  const k = wrap.userData.kind;
  return k === 'module' || k === 'wall';
}

function collectSolids(): void {
  solidMeshes = [];
  // Collision only cares about the player's CURRENT room. Other rooms'
  // groups also live in worldGroup (for portal rendering), but their
  // matrices are scratched per pass and they shouldn't influence
  // collision against the player.
  const room = portalScene.getRoomGroup(currentRoomId);
  if (!room) return;
  room.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.userData.placeholder === true) return;
    // Walk up to find the placement wrap and check its kind.
    let p: THREE.Object3D | null = obj.parent;
    while (p && p !== room && p.userData.kind === undefined) p = p.parent;
    if (!p || p === room) return;
    if (p.userData.kind !== 'module' && p.userData.kind !== 'wall') return;
    const g = mesh.geometry as THREE.BufferGeometry & { boundsTree?: unknown };
    if (g && !g.boundsTree) {
      try { g.computeBoundsTree(); } catch { /* non-indexed or empty: skip */ }
    }
    solidMeshes.push(mesh);
  });
  if (currentRoom) buildDebugOverlay(currentRoom);
}

const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();

function canMoveAxis(fromX: number, fromZ: number, dx: number, dz: number): boolean {
  if (dx === 0 && dz === 0) return true;
  if (solidMeshes.length === 0) return true;
  const len = Math.hypot(dx, dz);
  const dirX = dx / len, dirZ = dz / len;
  // Perpendicular in XZ plane (rotates 90° CCW).
  const perpX = -dirZ, perpZ = dirX;
  _rayDir.set(dirX, 0, dirZ);
  const reach = len + PLAYER_RADIUS + SAFETY_MARGIN;
  for (const off of [-1, 0, 1]) {
    const ox = fromX + perpX * PLAYER_RADIUS * off;
    const oz = fromZ + perpZ * PLAYER_RADIUS * off;
    for (const h of COLLIDE_HEIGHTS) {
      _rayOrigin.set(ox, h, oz);
      raycaster.set(_rayOrigin, _rayDir);
      raycaster.far = reach;
      const hits = raycaster.intersectObjects(solidMeshes, false);
      if (hits.length > 0 && hits[0]!.distance < len + PLAYER_RADIUS) return false;
    }
  }
  return true;
}

function isPositionClear(x: number, z: number): boolean {
  if (solidMeshes.length === 0) return true;
  _rayDir.set(1, 0, 0);
  for (let i = 0; i < 4; i++) {
    const angle = (i * Math.PI) / 2;
    _rayDir.set(Math.cos(angle), 0, Math.sin(angle));
    _rayOrigin.set(x, COLLIDE_HEIGHTS[1]!, z);
    raycaster.set(_rayOrigin, _rayDir);
    raycaster.far = PLAYER_RADIUS + SAFETY_MARGIN;
    const hits = raycaster.intersectObjects(solidMeshes, false);
    if (hits.length > 0) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Player state
// ---------------------------------------------------------------------------

interface Player {
  position: THREE.Vector3;   // feet position (Y = 0 on the floor)
  yaw: number;               // around world Y
  pitch: number;             // around local X (look up/down)
  velocity: THREE.Vector3;
}

const player: Player = {
  position: new THREE.Vector3(),
  yaw: 0,
  pitch: 0,
  velocity: new THREE.Vector3(),
};

// Robot model (loaded async). Hidden from main camera via layer mask.
let robotModel: THREE.Object3D | null = null;
// Robot's "default front" needs an extra yaw offset to face the same
// direction as the camera. Kenney's Butter Robot model isn't oriented
// along -Z out of the box; this constant aligns it. Positive π/2 turns
// the model right by 90° from the player's facing.
const ROBOT_YAW_OFFSET = Math.PI / 2;
// Robot world-space height the player wants — large enough to read as a
// person-sized companion in self-in-loop, not a doll on the floor.
const ROBOT_SCALE = 2;

function loadRobot(): void {
  const loader = new GLTFLoader();
  loader.load(ROBOT_URL, (gltf) => {
    const m = gltf.scene;
    m.position.set(0, 0, 0);
    m.scale.setScalar(ROBOT_SCALE);
    m.updateMatrixWorld(true);

    // Find the actual lowest world-Y by walking every vertex in every
    // mesh and applying that mesh's matrixWorld. setFromObject — even
    // with precise=true — was still under-correcting on this GLB
    // (probably some intermediate Object3D node with a non-identity
    // matrix that the Box3 helper missed). Brute-force is slow but
    // runs exactly once at load time and is unambiguous.
    let minY = Infinity;
    const v = new THREE.Vector3();
    m.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pos = mesh.geometry?.attributes?.position as THREE.BufferAttribute | undefined;
      if (!pos) return;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        v.applyMatrix4(mesh.matrixWorld);
        if (v.y < minY) minY = v.y;
      }
    });
    if (Number.isFinite(minY)) m.position.y = -minY;

    m.traverse((n) => n.layers.set(LAYER_PLAYER));
    robotModel = m;
    scene.add(m);
  });
}

function syncRobot(): void {
  if (!robotModel) return;
  robotModel.position.x = player.position.x;
  robotModel.position.z = player.position.z;
  robotModel.rotation.y = player.yaw + ROBOT_YAW_OFFSET;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const keysDown = new Set<string>();
let pointerLocked = false;

document.addEventListener('keydown', (ev) => {
  // Ctrl+Shift+D — debug camera toggle. Always handled, regardless of lock.
  if (ev.key === 'D' && ev.ctrlKey && ev.shiftKey) {
    ev.preventDefault();
    usingDebugCam = !usingDebugCam;
    debugGroup.visible = usingDebugCam;
    worldGroup.visible = !usingDebugCam;
    refreshStatus();
    return;
  }
  // Spray color: 1-6 picks directly, Q cycles to the next.
  if (ev.key >= '1' && ev.key <= '6') {
    setActiveColor((Number(ev.key) - 1) as ColorIndex);
    return;
  }
  if (ev.key.toLowerCase() === 'q' && !ev.repeat) {
    setActiveColor(((activeColor + 1) % SPRAY_COLOR_COUNT) as ColorIndex);
    return;
  }
  keysDown.add(ev.key.toLowerCase());
});
document.addEventListener('keyup', (ev) => {
  keysDown.delete(ev.key.toLowerCase());
});
window.addEventListener('blur', () => keysDown.clear());

$canvas.addEventListener('click', () => {
  if (!pointerLocked) $canvas.requestPointerLock();
});

// Left mouse sprays once locked, and holding paints a continuous line
// (throttled in the tick loop). When not locked the click above just grabs
// the pointer, so the same click never both locks and sprays.
let sprayHeld = false;
let lastSprayAt = 0; // seconds
const SPRAY_INTERVAL = 0.125; // ~8 marks/sec while held.

$canvas.addEventListener('mousedown', (ev) => {
  if (ev.button === 0 && pointerLocked) {
    sprayHeld = true;
    trySpray();
    lastSprayAt = performance.now() / 1000;
  }
});
document.addEventListener('mouseup', (ev) => {
  if (ev.button === 0) sprayHeld = false;
});
window.addEventListener('blur', () => { sprayHeld = false; });

document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === $canvas;
  $overlayLock.classList.toggle('hidden', pointerLocked);
  if (!pointerLocked) sprayHeld = false;
});

document.addEventListener('mousemove', (ev) => {
  if (!pointerLocked) return;
  player.yaw -= ev.movementX * MOUSE_SENS;
  player.pitch -= ev.movementY * MOUSE_SENS;
  player.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, player.pitch));
});

// ---------------------------------------------------------------------------
// Movement (per-axis slide collision)
// ---------------------------------------------------------------------------

function updateMovement(dt: number): void {
  // Input vector in camera-local space: +Z = forward (because of the
  // post-yaw rotation we do below, +Z in local space points along the
  // camera's forward direction once we negate the look-vector).
  let mx = 0, mz = 0;
  if (keysDown.has('w')) mz += 1;
  if (keysDown.has('s')) mz -= 1;
  if (keysDown.has('d')) mx += 1;
  if (keysDown.has('a')) mx -= 1;
  if (mx === 0 && mz === 0) return;

  const len = Math.hypot(mx, mz);
  mx /= len; mz /= len;

  // Uniform speed — no sprint (keeps the quest's per-leg timer honest, same as 2D).
  const step = WALK_SPEED * dt;

  // Yaw-relative forward / right. Camera default forward = -Z; after a
  // yaw rotation Y by `yaw`, world-forward = (-sin(yaw), 0, -cos(yaw)).
  const sin = Math.sin(player.yaw);
  const cos = Math.cos(player.yaw);
  const fx = -sin, fz = -cos;
  const rx = cos,  rz = -sin;

  const dx = (fx * mz + rx * mx) * step;
  const dz = (fz * mz + rz * mx) * step;

  // Per-axis slide: try X first, then Z. Each axis is its own swept-ray
  // test against the mesh BVH, so refusing one axis still allows the
  // other — the player skims along a wall instead of getting pinned.
  if (canMoveAxis(player.position.x, player.position.z, dx, 0)) {
    player.position.x += dx;
  }
  if (canMoveAxis(player.position.x, player.position.z, 0, dz)) {
    player.position.z += dz;
  }
}

function syncCamera(): void {
  fpsCam.position.set(player.position.x, EYE_HEIGHT, player.position.z);
  fpsCam.rotation.y = player.yaw;
  fpsCam.rotation.x = player.pitch;
}

// ---------------------------------------------------------------------------
// Room loading & scene build
// ---------------------------------------------------------------------------

let needsRebuild = false;
const assets = new AssetCache({
  onAssetLoaded: () => {
    // A GLB / variant texture finished loading. Defer the rebuild to the
    // start of the next tick rather than running it inside the load
    // callback: callbacks can fire after the visible-set has already
    // been computed for this frame, and rebuilding mid-frame leaves the
    // scene with rooms that haven't had their matrices set, producing a
    // dark-screen flicker. Coalescing also collapses N callbacks into
    // one rebuild per frame.
    needsRebuild = true;
  },
});

// PortalScene owns one prebuilt THREE.Group per maze room. It's added to
// the existing worldGroup so the FPS render loop can address all groups
// at once. Built on every maze regen.
const portalScene = new PortalScene(worldGroup, assets);

// Spray-can: per-instance surface marks the player leaves to map the maze.
// `sprayLayer` is the data (survives scene rebuilds); `sprayMarks` renders it
// as an InstancedMesh child of each room group.
const sprayLayer = new SprayLayer3D();
const sprayMarks = new SprayMarksRenderer();
const sprayRaycaster = new THREE.Raycaster();
let activeColor: ColorIndex = 0;

function setActiveColor(c: ColorIndex): void {
  activeColor = c;
  const sw = document.getElementById('spray-swatch');
  if (sw) sw.style.background = SPRAY_COLORS[c];
  const cross = document.getElementById('crosshair');
  if (cross) cross.style.background = SPRAY_COLORS[c];
}

// --- Quest (Phase 15): procedural markers + proximity activation ---------
const questMarkers = new QuestMarkers();
let quest: Quest | null = null;
// The current room while the player stands inside its marker radius — used to
// edge-trigger one press per approach (the FPS analog of 2D's step-onto-cell).
let lastQuestRoom: number | null = null;
// Difficulty from URL params (homepage links set them); persists across regen.
const questParams = { switchCount: 0, margin: 1.5, forceRedraw: false };
const ACTIVATE_RADIUS = 2.0; // meters — half a cell; walk up to the marker.

// Re-attach quest markers to the room groups from live quest state. Called
// after every scene rebuild and whenever a press/fail changes a marker's look.
function reapplyQuestMarkers(): void {
  if (!maze) return;
  for (const inst of maze.rooms) {
    const g = portalScene.getRoomGroup(inst.id);
    if (!g) continue;
    let spec: MarkerSpec | null = null;
    if (inst.role === 'switch') {
      spec = { role: 'switch', color: (inst.switchColor ?? 0) as ColorIndex, on: quest?.isSwitchPressed(inst.id) ?? false };
    } else if (inst.role === 'exit') {
      spec = { role: 'exit', color: 0, on: quest?.isExitUnlocked() ?? false };
    }
    questMarkers.apply(g, spec, (inst.template.width * CELL) / 2, (inst.template.height * CELL) / 2);
  }
}

// Proximity-activate the current room's switch/exit marker (edge-triggered),
// advance the per-leg timer, and refresh the HUD / win overlay.
function handleQuest3D(dt: number): void {
  if (!quest || !maze) return;
  const inst = roomById3D(maze, currentRoomId);
  let inside: number | null = null;
  if (inst?.role) {
    const cx = (inst.template.width * CELL) / 2;
    const cz = (inst.template.height * CELL) / 2;
    if (Math.hypot(player.position.x - cx, player.position.z - cz) <= ACTIVATE_RADIUS) {
      inside = currentRoomId;
    }
  }
  if (inside !== null && inside !== lastQuestRoom) {
    const changed = inst!.role === 'switch' ? quest.pressSwitch(inside) : quest.tryExit(inside);
    if (changed) reapplyQuestMarkers();
  }
  lastQuestRoom = inside;

  if (quest.tick(dt) === 'fail') {
    reapplyQuestMarkers();
    refreshStatus();
  }
  if (quest.phase === 'won') showWin();
  updateQuestHud3D();
}

// Quest HUD (target swatch + countdown bar). Hidden when no quest / on win.
function updateQuestHud3D(): void {
  const panel = document.getElementById('quest');
  const msg = document.getElementById('quest-msg');
  const bar = document.getElementById('quest-bar') as HTMLElement | null;
  const timer = document.getElementById('quest-timer') as HTMLElement | null;
  if (!panel || !msg || !bar || !timer) return;

  if (!quest || quest.phase === 'won') { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');

  if (quest.phase === 'idle') {
    msg.innerHTML = `Walk into any switch to begin — find all <b>${quest.switchCount}</b>`;
    timer.style.visibility = 'hidden';
    return;
  }
  timer.style.visibility = 'visible';
  const secs = `<span class="qsecs">${quest.timeLeft.toFixed(1)}s</span>`;
  if (quest.targetIsExit) {
    msg.innerHTML = `Reach the <b>EXIT</b> gate! ${secs}`;
  } else if (quest.targetColor !== null) {
    const sw = `<span class="qswatch" style="background:${SPRAY_COLORS[quest.targetColor]}"></span>`;
    msg.innerHTML = `Next switch: ${sw} ${secs}`;
  }
  const frac = quest.legBudget > 0 ? Math.max(0, Math.min(1, quest.timeLeft / quest.legBudget)) : 0;
  bar.style.width = `${(frac * 100).toFixed(1)}%`;
  bar.style.background = frac > 0.33 ? '#40e060' : '#ff4040';
}

function showWin(): void { document.getElementById('win-overlay')?.classList.remove('hidden'); }
function hideWin(): void { document.getElementById('win-overlay')?.classList.add('hidden'); }

// Re-attach mark meshes to the (possibly freshly rebuilt) room groups. Mark
// DATA lives in sprayLayer; the meshes are children of room groups, which get
// recreated on every portalScene.rebuild (maze regen + asset streaming).
function reapplyMarks(): void {
  if (!maze) return;
  for (const inst of maze.rooms) {
    const g = portalScene.getRoomGroup(inst.id);
    if (g) sprayMarks.apply(g, sprayLayer.get(inst.id));
  }
}

// Collect every mesh in a room group that the spray ray may hit — floors,
// walls, modules, decos, ceiling — but not the mark mesh or load placeholders.
function collectSprayTargets(group: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (m.userData.sprayMarks === true) return;
    if (m.userData.questMarker === true) return;
    if (m.userData.placeholder === true) return;
    out.push(m);
  });
  return out;
}

const _sprayDir = new THREE.Vector3();
const _sprayNormal = new THREE.Vector3();   // world-space hit normal
const _sprayLocalNrm = new THREE.Vector3(); // hit normal in the target room's frame
const _sprayLocalPt = new THREE.Vector3();  // hit point in the target room's frame
const _sprayInv = new THREE.Matrix4();      // inverse of a visible room's transform
// Flat ground plane at world y=0. Portal transforms only translate in XZ and
// rotate around Y, so EVERY visible room's floor stays at world y=0 — this one
// plane serves them all. Used as the default spray target: the floor backdrop
// spans the whole room, so it's gap-free and never culled, unlike the kit's
// raised/angled corner pieces whose slanted faces produce dead zones. For a
// maze-mapping tool we want flat ground marks anyway; real mesh geometry is
// used only when the player directly faces a near vertical wall.
const _floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _floorPt = new THREE.Vector3();
const WALL_NORMAL_MAX_Y = 0.4; // |normal.y| below this counts as "wall-ish".

interface SprayCandidate {
  roomId: number;
  dist: number;
  lx: number; ly: number; lz: number;   // hit point, target room's local frame
  nx: number; ny: number; nz: number;   // hit normal, target room's local frame
}

// Spray the surface under the crosshair — including surfaces seen THROUGH a
// portal. We walk the same visible set the renderer uses; for each visible
// room we raycast its geometry (and its floor plane) at that room's portal
// transform, gate the hit by the LOS doorway chain (so you can only mark what
// you can actually see through the opening), and keep the nearest candidate
// across all rooms. The winning hit is converted into that room INSTANCE's
// local frame before storing, so it rides every future portal/loop transform.
function trySpray(): void {
  if (!pointerLocked || usingDebugCam || !maze) return;

  fpsCam.getWorldDirection(_sprayDir);
  sprayRaycaster.set(fpsCam.position, _sprayDir);
  sprayRaycaster.far = SPRAY_MAX_DIST;

  const visible = portalScene.computeVisibleSet(fpsCam.position, currentRoomId, {
    maxDepth: MAX_PORTAL_DEPTH,
    losSampleN: LOS_SAMPLE_N,
  });

  let best: SprayCandidate | null = null;
  for (const vr of visible) {
    const group = portalScene.getRoomGroup(vr.roomId);
    const inst = roomById3D(maze, vr.roomId);
    if (!group || !inst) continue;
    const c = considerRoom(vr, group, inst.template, best ? best.dist : Infinity);
    if (c) best = c;
  }

  if (!best) return;
  sprayLayer.add(best.roomId, {
    x: best.lx, y: best.ly, z: best.lz,
    nx: best.nx, ny: best.ny, nz: best.nz,
    color: activeColor,
  });
  const g = portalScene.getRoomGroup(best.roomId);
  if (g) sprayMarks.apply(g, sprayLayer.get(best.roomId));
}

// Raycast one visible room at its portal transform. Returns the nearest spray
// candidate in that room's local frame if it beats `bestDist` and is visible
// through the LOS chain, else null.
function considerRoom(
  vr: VisibleRoom, group: THREE.Group, room: RoomTemplate3D, bestDist: number,
): SprayCandidate | null {
  // Pose the group at this room's portal transform so the raycast + floor
  // intersection land in the same world frame the player sees. The render
  // loop rewrites matrix/visibility next frame, so no restore is needed.
  group.matrix.copy(vr.transform);
  group.visible = true;
  group.updateMatrixWorld(true);
  _sprayInv.copy(vr.transform).invert();

  // The hit must be reachable through every doorway on the chain back to the
  // player (empty chain at depth 0 ⇒ trivially visible). Same LOS test the
  // renderer uses, so you can't mark a neighbour's wall you can't actually see.
  const losOk = (wp: THREE.Vector3): boolean => {
    for (const rect of vr.chain) if (!lineThroughRect(fpsCam.position, wp, rect)) return false;
    return true;
  };

  const hits = sprayRaycaster.intersectObjects(collectSprayTargets(group), false);
  const meshHit = hits[0];
  const meshOk = !!meshHit && meshHit.distance <= SPRAY_MAX_DIST && losOk(meshHit.point);
  if (meshOk) {
    _sprayNormal.set(0, 1, 0);
    if (meshHit!.face) {
      _sprayNormal.copy(meshHit!.face.normal).transformDirection(meshHit!.object.matrixWorld).normalize();
    }
  }

  // Floor-plane hit, bounded to THIS room's footprint (checked in its local
  // frame) so aiming over a wall top doesn't drop a mark out in the void.
  let floorOk = false;
  let floorDist = Infinity;
  if (sprayRaycaster.ray.intersectPlane(_floorPlane, _floorPt) && losOk(_floorPt)) {
    _sprayLocalPt.copy(_floorPt).applyMatrix4(_sprayInv);
    const W = room.width * CELL;
    const H = room.height * CELL;
    if (_sprayLocalPt.x >= 0 && _sprayLocalPt.x <= W && _sprayLocalPt.z >= 0 && _sprayLocalPt.z <= H) {
      floorDist = fpsCam.position.distanceTo(_floorPt);
      floorOk = floorDist <= SPRAY_MAX_DIST;
    }
  }

  // Default to the flat floor; take the mesh only when it's a near vertical
  // surface the player faces (a wall) that's nearer than the floor, or when
  // there's no floor hit (e.g. looking up at the ceiling).
  const wallish = meshOk && Math.abs(_sprayNormal.y) < WALL_NORMAL_MAX_Y;
  const useMesh = meshOk && (!floorOk || (wallish && meshHit!.distance < floorDist));

  let dist: number;
  if (useMesh) {
    dist = meshHit!.distance;
    if (dist >= bestDist) return null;
    _sprayLocalPt.copy(meshHit!.point).applyMatrix4(_sprayInv);
    _sprayLocalNrm.copy(_sprayNormal).transformDirection(_sprayInv).normalize();
  } else if (floorOk) {
    dist = floorDist;
    if (dist >= bestDist) return null;
    _sprayLocalPt.copy(_floorPt).applyMatrix4(_sprayInv);
    _sprayLocalNrm.set(0, 1, 0).transformDirection(_sprayInv).normalize();
  } else {
    return null; // nothing usable in this room
  }

  return {
    roomId: vr.roomId, dist,
    lx: _sprayLocalPt.x, ly: _sprayLocalPt.y, lz: _sprayLocalPt.z,
    nx: _sprayLocalNrm.x, ny: _sprayLocalNrm.y, nz: _sprayLocalNrm.z,
  };
}

let currentRoom: RoomTemplate3D | null = null;
let maze: Maze3D | null = null;
let currentRoomId = 0;
let templatePool: RoomTemplate3D[] = [];
let lastSeed = 0;

// Crossing tolerance — once the player's centre is this far past the
// doorway plane (in meters) we count it as crossed. Small positive value
// keeps us from flickering between rooms when the player presses against
// the doorway frame. Teleport math (portal-continuity) handles where the
// player lands; no separate reentry offset needed.
const DOORWAY_CROSS_EPS = 0.05;

// (Room geometry build moved into PortalScene.rebuild — every maze room
// gets a prebuilt group that's positioned + masked per-frame for portals.)

function buildDebugOverlay(room: RoomTemplate3D): void {
  // Tear down everything except the player marker (which lives here too).
  for (let i = debugGroup.children.length - 1; i >= 0; i--) {
    const c = debugGroup.children[i]!;
    if (c === playerMarker) continue;
    debugGroup.remove(c);
  }

  const W = room.width * CELL;
  const H = room.height * CELL;

  // Floor fill so the schematic isn't black-on-black.
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H),
    new THREE.MeshBasicMaterial({ color: 0x1f232b }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(W / 2, 0, H / 2);
  debugGroup.add(floor);

  // Cell grid (subtle).
  const grid = new THREE.GridHelper(Math.max(W, H), Math.max(room.width, room.height), 0x2c313b, 0x2c313b);
  grid.position.set(W / 2, 0.01, H / 2);
  debugGroup.add(grid);

  // Outer room boundary (white).
  const outerShape = new THREE.Shape();
  outerShape.moveTo(0, 0);
  outerShape.lineTo(W, 0);
  outerShape.lineTo(W, H);
  outerShape.lineTo(0, H);
  outerShape.lineTo(0, 0);
  const outerPts = outerShape.getPoints();
  const outerGeom = new THREE.BufferGeometry().setFromPoints(
    outerPts.map((p) => new THREE.Vector3(p.x, 0.02, p.y)),
  );
  debugGroup.add(new THREE.LineLoop(outerGeom, new THREE.LineBasicMaterial({ color: 0xe6e6e6 })));

  // Doorways (accent blue) — drawn as gaps over the perimeter line so
  // the player can see where the entries are.
  const doorMat = new THREE.MeshBasicMaterial({ color: 0x6ea8ff });
  for (const d of room.doorways) {
    let x0 = 0, x1 = 0, z0 = 0, z1 = 0;
    if (d.side === 'N') { x0 = d.position * CELL; x1 = x0 + d.width * CELL; z0 = -0.2; z1 = 0.2; }
    else if (d.side === 'S') { x0 = d.position * CELL; x1 = x0 + d.width * CELL; z0 = H - 0.2; z1 = H + 0.2; }
    else if (d.side === 'W') { z0 = d.position * CELL; z1 = z0 + d.width * CELL; x0 = -0.2; x1 = 0.2; }
    else { z0 = d.position * CELL; z1 = z0 + d.width * CELL; x0 = W - 0.2; x1 = W + 0.2; }
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(x1 - x0, z1 - z0),
      doorMat,
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((x0 + x1) / 2, 0.03, (z0 + z1) / 2);
    debugGroup.add(mesh);
  }

  // Solid mesh outlines (cyan) — flatten the 3D bounding box of every
  // collision mesh into a 2D rectangle at floor level. Gives a clean
  // top-down "floor plan" view of where the player will bump into things.
  const solidMat = new THREE.LineBasicMaterial({ color: 0x6ea8ff });
  const bbox = new THREE.Box3();
  for (const mesh of solidMeshes) {
    bbox.setFromObject(mesh);
    if (bbox.isEmpty()) continue;
    const x0 = bbox.min.x, x1 = bbox.max.x;
    const z0 = bbox.min.z, z1 = bbox.max.z;
    const pts = [
      new THREE.Vector3(x0, 0.04, z0),
      new THREE.Vector3(x1, 0.04, z0),
      new THREE.Vector3(x1, 0.04, z1),
      new THREE.Vector3(x0, 0.04, z1),
    ];
    debugGroup.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), solidMat));
  }
}

function frameDebugCam(room: RoomTemplate3D): void {
  const W = room.width * CELL;
  const H = room.height * CELL;
  const aspect = $canvas.width / Math.max(1, $canvas.height);
  const margin = CELL;
  const viewH = Math.max(H + margin * 2, (W + margin * 2) / aspect);
  const viewW = viewH * aspect;
  debugCam.left = -viewW / 2;
  debugCam.right = viewW / 2;
  debugCam.top = viewH / 2;
  debugCam.bottom = -viewH / 2;
  debugCam.position.set(W / 2, 80, H / 2);
  debugCam.lookAt(W / 2, 0, H / 2);
  debugCam.updateProjectionMatrix();
}

function findSpawn(room: RoomTemplate3D): THREE.Vector3 {
  // Spiral out from the room's centre, looking for a cell whose centre is
  // collision-free. Always succeeds for any non-trivial authored room.
  const cx = Math.floor(room.width / 2);
  const cy = Math.floor(room.height / 2);
  const tries: [number, number][] = [[0, 0]];
  const max = Math.max(room.width, room.height);
  for (let r = 1; r < max; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        tries.push([dx, dy]);
      }
    }
  }
  for (const [dx, dy] of tries) {
    const tx = cx + dx, ty = cy + dy;
    if (tx < 0 || tx >= room.width || ty < 0 || ty >= room.height) continue;
    const wx = tx * CELL + CELL / 2;
    const wz = ty * CELL + CELL / 2;
    if (isPositionClear(wx, wz)) return new THREE.Vector3(wx, 0, wz);
  }
  // Fallback: room centre.
  return new THREE.Vector3((room.width * CELL) / 2, 0, (room.height * CELL) / 2);
}

// Swap the renderer to a different room instance in the maze. Rebuilds the
// scene + collision set; does NOT touch player position or yaw — those are
// handled by either the spawn logic (initial load) or the teleport math
// (doorway crossing).
// Mark a different room as the player's "current" room. Doesn't rebuild
// any geometry — all room groups are already built; portalScene picks
// which to show each frame. This just updates collision (now points at
// the new room's mesh BVHs) and the debug overlay.
function switchToRoom(roomId: number): void {
  if (!maze) return;
  const inst = roomById3D(maze, roomId);
  if (!inst) return;
  currentRoomId = roomId;
  currentRoom = inst.template;
  collectSolids();
  frameDebugCam(inst.template);
  refreshStatus();
}

function refreshStatus(): void {
  const r = currentRoom;
  if (!r || !maze) return;
  const camLabel = usingDebugCam ? 'debug' : 'fps';
  const conn = maze.connections.length;
  const blocked = maze.blocked.length;
  $status.textContent =
    `maze: ${maze.rooms.length} rooms · ${conn} open · ${blocked} blocked · ` +
    `here: ${r.id} (${r.width}×${r.height} ${r.kit}) · cam: ${camLabel} · seed: ${lastSeed}`;
}

// ---------------------------------------------------------------------------
// Doorway crossing — detect when the player capsule centre has moved past
// a doorway plane and is inside the doorway opening footprint, then
// teleport them to the partner doorway in the partner room.
//
// Geometry recap: a doorway on side X of a room sits at a specific cell
// position p with width w (always 1 in the authored rooms, but the data
// model allows wider openings). The plane equations are:
//
//   side N → z = 0,            opening x ∈ [p·CELL, (p+w)·CELL]
//   side S → z = height·CELL,  opening x ∈ [p·CELL, (p+w)·CELL]
//   side W → x = 0,            opening z ∈ [p·CELL, (p+w)·CELL]
//   side E → x = width·CELL,   opening z ∈ [p·CELL, (p+w)·CELL]
//
// We use the player's "fraction along the opening" to position them at
// the partner doorway. Camera yaw is rotated by (INWARD[partner] −
// OUTWARD[exit]) so the player keeps moving "forward" relative to the
// door planes (otherwise they'd often emerge facing back the way they
// came and immediately teleport again).
// ---------------------------------------------------------------------------

interface CrossingInfo {
  doorway: DoorwayDef;
  fraction: number; // 0..1 along the doorway opening
}

function detectCrossing(): CrossingInfo | null {
  if (!maze || !currentRoom) return null;
  const W = currentRoom.width;
  const H = currentRoom.height;
  const px = player.position.x;
  const pz = player.position.z;

  for (const d of openDoorwaysFor3D(maze, currentRoomId)) {
    const op0 = d.position * CELL;
    const op1 = (d.position + d.width) * CELL;
    if (d.side === 'N' && pz < -DOORWAY_CROSS_EPS && px >= op0 && px < op1) {
      return { doorway: d, fraction: (px - op0) / (op1 - op0) };
    }
    if (d.side === 'S' && pz > H * CELL + DOORWAY_CROSS_EPS && px >= op0 && px < op1) {
      return { doorway: d, fraction: (px - op0) / (op1 - op0) };
    }
    if (d.side === 'W' && px < -DOORWAY_CROSS_EPS && pz >= op0 && pz < op1) {
      return { doorway: d, fraction: (pz - op0) / (op1 - op0) };
    }
    if (d.side === 'E' && px > W * CELL + DOORWAY_CROSS_EPS && pz >= op0 && pz < op1) {
      return { doorway: d, fraction: (pz - op0) / (op1 - op0) };
    }
  }
  return null;
}

function teleportThrough(exitDoor: DoorwayDef, _fraction: number): void {
  if (!maze) return;
  const partner = partnerOf3D(maze, currentRoomId, exitDoor.id);
  if (!partner) return;
  const partnerInst = roomById3D(maze, partner.roomId);
  if (!partnerInst) return;
  const partnerDoor = doorwayOnRoom3D(partnerInst, partner.doorwayId);
  if (!partnerDoor) return;
  const currentInst = roomById3D(maze, currentRoomId);
  if (!currentInst) return;

  // Portal-continuity teleport. The portal-render placed the partner
  // room in the player's current frame via T = portalLocalTransform(
  // current, exit, partner, partnerDoor). Now that the player has
  // crossed the doorway, we make `partner` the new current room (T
  // becomes identity) and apply T_inverse to the player's world
  // position + yaw. Result: the visible partner room stays in the
  // same screen pixels across the swap, so the player sees no jump.
  const T = portalLocalTransform(currentInst.template, exitDoor, partnerInst.template, partnerDoor);
  const Tinv = new THREE.Matrix4().copy(T).invert();

  player.position.applyMatrix4(Tinv);

  // Yaw: T rotates the partner around Y by some θ. Inverse rotation is
  // −θ. Apply to player.yaw so the camera's world look direction is
  // preserved (just expressed in partner's local frame now).
  _teleportRot.extractRotation(T);
  _teleportEuler.setFromRotationMatrix(_teleportRot, 'YXZ');
  player.yaw -= _teleportEuler.y;

  switchToRoom(partner.roomId);
  syncCamera();
}

const _teleportRot = new THREE.Matrix4();
const _teleportEuler = new THREE.Euler(0, 0, 0, 'YXZ');

// ---------------------------------------------------------------------------
// Resize + animation loop
// ---------------------------------------------------------------------------

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  const aspect = w / Math.max(1, h);
  fpsCam.aspect = aspect;
  fpsCam.updateProjectionMatrix();
  fpsCam.layers.enable(0);
  fpsCam.layers.disable(LAYER_PLAYER);
  if (currentRoom) frameDebugCam(currentRoom);
}
window.addEventListener('resize', resize);

let lastTime = performance.now();

// Pre-allocated scratch so the tick loop doesn't churn the GC.
const _selfLoopPos = new THREE.Vector3();
const _selfLoopRot = new THREE.Matrix4();
const _selfLoopEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function tick(now: number): void {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  // Coalesced rebuild from async asset loads. Done at top-of-frame so the
  // scene is consistent through movement, teleport, visible-set and
  // render — no mid-frame surprises.
  if (needsRebuild && maze) {
    portalScene.rebuild(maze);
    reapplyMarks(); // rebuild dropped the mark meshes; re-attach from data.
    reapplyQuestMarkers(); // ditto for quest markers.
    collectSolids();
    if (currentRoom) buildDebugOverlay(currentRoom);
    needsRebuild = false;
  }

  updateMovement(dt);

  // Check for doorway crossing AFTER movement: if the player's new centre
  // is past a doorway plane within the opening, swap rooms and translate
  // them to the partner doorway. Only one crossing per frame is possible
  // at our speeds.
  const cross = detectCrossing();
  if (cross) teleportThrough(cross.doorway, cross.fraction);

  // Quest must advance every frame (timer ticks even while standing still).
  handleQuest3D(dt);

  // Continuous spray while LMB is held (throttled). The initial mark fires on
  // mousedown; this paints the rest as the player moves/aims.
  if (sprayHeld && pointerLocked && !usingDebugCam) {
    const t = now / 1000;
    if (t - lastSprayAt >= SPRAY_INTERVAL) {
      trySpray();
      lastSprayAt = t;
    }
  }

  syncCamera();
  syncRobot();

  if (usingDebugCam) {
    renderDebug();
  } else {
    renderFps();
  }

  requestAnimationFrame(tick);
}

// FPS path: portal multi-pass. Each visible room is one render call with
// the renderer's global clipping planes set to that room's portal
// frustum. Deepest-first; the depth buffer naturally handles ordering
// because closer geometry has nearer Z values regardless of pass order.
//
// Self-in-loop: when a remote pass targets the player's CURRENT room
// (the maze loops back), we temporarily enable LAYER_PLAYER on the FPS
// camera and re-pose the robot model at `transform · player.position`
// so the player sees themselves through the chain.
function renderFps(): void {
  if (!maze) return;
  debugGroup.visible = false;

  const visible = portalScene.computeVisibleSet(fpsCam.position, currentRoomId, {
    maxDepth: MAX_PORTAL_DEPTH,
    losSampleN: LOS_SAMPLE_N,
  });

  // Stash robot state so each pass can override.
  const savedRobotPos = robotModel ? robotModel.position.clone() : null;
  const savedRobotYaw = robotModel ? robotModel.rotation.y : 0;
  if (robotModel) robotModel.visible = false;
  fpsCam.layers.disable(LAYER_PLAYER);

  renderer.autoClear = false;
  renderer.clear();

  portalScene.render(renderer, scene, fpsCam, visible,
    (vr) => {
      if (vr.depth > 0 && vr.roomId === currentRoomId && robotModel) {
        // Self-in-loop: position the player model at the transformed
        // copy of the player's world position so they see themselves
        // through the portal chain. Yaw composes too: the portal
        // transform rotates the room around Y by some θ; the model's
        // yaw should incorporate that on top of the player's own yaw.
        _selfLoopPos.copy(player.position).applyMatrix4(vr.transform);
        robotModel.position.copy(_selfLoopPos);
        _selfLoopRot.extractRotation(vr.transform);
        _selfLoopEuler.setFromRotationMatrix(_selfLoopRot, 'YXZ');
        robotModel.rotation.y = player.yaw + _selfLoopEuler.y + ROBOT_YAW_OFFSET;
        robotModel.visible = true;
        fpsCam.layers.enable(LAYER_PLAYER);
      }
    },
    (vr) => {
      if (vr.depth > 0 && vr.roomId === currentRoomId && robotModel) {
        robotModel.visible = false;
        fpsCam.layers.disable(LAYER_PLAYER);
      }
    },
  );

  // Guaranteed player-room pass. portalScene.render only handles depth>0
  // remote rooms; here we always render the player's current room at
  // identity with no clipping. Eliminates the "dark frame" failure mode
  // where the depth-0 entry in the visible set was missing or carrying a
  // stale transform from a previous loop pass.
  const playerGroup = portalScene.getRoomGroup(currentRoomId);
  if (playerGroup) {
    for (const g of worldGroup.children) g.visible = (g === playerGroup);
    playerGroup.matrix.identity();
    playerGroup.updateMatrixWorld(true);
    renderer.clippingPlanes = [];
    renderer.render(scene, fpsCam);
    playerGroup.visible = false;
  }

  renderer.autoClear = true;
  if (robotModel && savedRobotPos) {
    robotModel.position.copy(savedRobotPos);
    robotModel.rotation.y = savedRobotYaw;
    robotModel.visible = true; // visible for debug cam; FPS cam still masks layer 1
  }
}

// Debug path: single pass with the orthographic top-down camera, showing
// the schematic overlay (built by buildDebugOverlay) and the player
// marker, plus the robot model via the debug cam's layer-1 enable.
function renderDebug(): void {
  syncPlayerMarker();
  // Hide every prebuilt room group so the schematic isn't competing with
  // the dim wall-tops from above.
  for (const g of worldGroup.children) g.visible = false;
  debugGroup.visible = true;
  renderer.clippingPlanes = [];
  renderer.autoClear = true;
  renderer.render(scene, debugCam);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

// Generate a fresh maze from the loaded template pool. Picks a spawn room
// (the maze's startRoomId), places the player at the room's centre or the
// first walkable cell out from there, and updates the URL so the seed is
// shareable.
function regenerate(seed: number, roomCount: number): GenerateResult3D | null {
  if (templatePool.length === 0) return null;
  const rng = mulberry32(seed);
  const result = generateMaze3D({
    pool: templatePool,
    roomCount,
    forceRedraw: questParams.forceRedraw,
    rng,
  });
  const m = result.maze;
  maze = m;
  lastSeed = seed;
  sprayLayer.clear(); // new maze → drop old instance marks.

  // Quest tagging + state (Phase 15). 3D has no special room templates — tag
  // random rooms as switches/exit post-generation and drop procedural markers.
  quest = null;
  lastQuestRoom = null;
  hideWin();
  if (questParams.switchCount > 0) {
    assignQuestRoles(m, questParams.switchCount, rng);
    const switches: SwitchInfo[] = m.rooms
      .filter((r) => r.role === 'switch')
      .map((r) => ({ roomId: r.id, color: (r.switchColor ?? 0) as ColorIndex }));
    const exit = m.rooms.find((r) => r.role === 'exit');
    if (exit && switches.length) {
      const view: QuestMazeView = {
        rooms: m.rooms.map((r) => ({
          id: r.id, width: r.template.width, height: r.template.height, doorways: r.template.doorways,
        })),
        openDoorways: (id) => openDoorwaysFor3D(m, id),
        partner: (id, did) => partnerOf3D(m, id, did),
      };
      // walkSpeed in cells/s (m/s ÷ 4) to match the cell-based distance graph.
      quest = new Quest({ maze: view, switches, exitRoomId: exit.id, walkSpeed: WALK_SPEED / CELL, margin: questParams.margin });
    }
  }

  // Prebuild a group per maze room so the portal renderer can flip them
  // visible/invisible per pass without re-loading GLBs each frame.
  portalScene.rebuild(maze);
  reapplyQuestMarkers();
  updateQuestHud3D();
  switchToRoom(maze.startRoomId);
  if (currentRoom) {
    const spawn = findSpawn(currentRoom);
    player.position.copy(spawn);
    player.yaw = 0;
    player.pitch = 0;
    syncCamera();
  }

  const url = new URL(window.location.href);
  url.searchParams.set('n', String(roomCount));
  url.searchParams.set('seed', String(seed));
  if (questParams.switchCount > 0) {
    url.searchParams.set('s', String(questParams.switchCount));
    url.searchParams.set('m', String(questParams.margin));
    if (questParams.forceRedraw) url.searchParams.set('redraw', '1'); else url.searchParams.delete('redraw');
  }
  window.history.replaceState({}, '', url.toString());

  if (!result.connected) {
    console.warn('[render3d] maze not fully connected after retries', result);
  }
  console.info('[render3d] maze generated', {
    rooms: result.maze.rooms.length,
    connections: result.maze.connections.length,
    blocked: result.maze.blocked.length,
    attempts: result.attempts,
    swaps: result.twoOptSwaps,
    seed,
  });
  refreshStatus();
  return result;
}

async function boot(): Promise<void> {
  resize();
  setActiveColor(0);
  loadRobot();

  let ids: string[] = [];
  try {
    ids = await loadRoom3DList();
  } catch (err) {
    $status.textContent = `couldn't list rooms: ${(err as Error).message}`;
    return;
  }
  if (ids.length === 0) {
    $status.textContent = 'no 3D rooms authored yet — see /editor3d.html';
    return;
  }

  $status.textContent = `loading ${ids.length} room templates…`;
  try {
    templatePool = await Promise.all(ids.map((id) => loadRoom3D(id)));
  } catch (err) {
    $status.textContent = `couldn't load rooms: ${(err as Error).message}`;
    return;
  }

  const url = new URL(window.location.href);
  const nFromUrl = parseInt(url.searchParams.get('n') ?? '', 10);
  const seedFromUrl = parseInt(url.searchParams.get('seed') ?? '', 10);
  const defaultCount = Math.min(12, ids.length);
  const initialN = Number.isFinite(nFromUrl) && nFromUrl > 0 ? nFromUrl : defaultCount;
  const initialSeed = Number.isFinite(seedFromUrl) ? seedFromUrl : Math.floor(Math.random() * 0xffffffff);

  // Quest difficulty from URL (homepage links set these); persists across regen.
  const sFromUrl = parseInt(url.searchParams.get('s') ?? '', 10);
  questParams.switchCount = Number.isFinite(sFromUrl) ? Math.max(0, Math.min(SPRAY_COLOR_COUNT, sFromUrl)) : 0;
  const mFromUrl = parseFloat(url.searchParams.get('m') ?? '');
  questParams.margin = Number.isFinite(mFromUrl) && mFromUrl > 0 ? mFromUrl : 1.5;
  questParams.forceRedraw = url.searchParams.get('redraw') === '1';

  $mazeN.value = String(initialN);
  $btnRegen.onclick = () => {
    const n = Math.max(1, parseInt($mazeN.value, 10) || defaultCount);
    regenerate(Math.floor(Math.random() * 0xffffffff), n);
  };
  const btnWin = document.getElementById('btn-win-restart');
  if (btnWin) btnWin.addEventListener('click', () => {
    const n = Math.max(1, parseInt($mazeN.value, 10) || defaultCount);
    regenerate(Math.floor(Math.random() * 0xffffffff), n);
  });

  regenerate(initialSeed, initialN);
  requestAnimationFrame(tick);
}

void boot();
