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
  AssetCache,
  CELL,
  placeDeco,
  placeModule,
  placeWall,
} from '../core3d/scene3d';
import { getEntry } from '../core3d/manifest';
import { loadRoom3D, loadRoom3DList } from '../core3d/room3dLoader';
import type { RoomTemplate3D } from '../core3d/roomTemplate3d';

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

const EYE_HEIGHT = 1.6;     // meters
const PLAYER_RADIUS = 0.4;  // meters
const WALK_SPEED = 4;       // m/s
const SPRINT_MULT = 1.8;
const MOUSE_SENS = 0.0022;  // radians per CSS pixel of mouse movement
const PITCH_LIMIT = Math.PI / 2 - 0.01;
const WALL_THICKNESS = 0.5; // collision AABB thickness for placed walls

const FOV = 70;
const NEAR = 0.05;
const FAR = 500;
const ROBOT_URL = '/Butter Robot.glb';

// Visibility layers — main camera ignores layer 1 (player model), debug
// camera sees it. Phase 11 will use this for self-in-loop rendering.
const LAYER_PLAYER = 1;

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const $canvas = $<HTMLCanvasElement>('canvas');
const $status = $<HTMLSpanElement>('status');
const $roomSelect = $<HTMLSelectElement>('room-select');
const $overlayLock = $<HTMLDivElement>('overlay-lock');

// ---------------------------------------------------------------------------
// three.js setup
// ---------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ canvas: $canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x0c0d11);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0c0d11, 30, 80);

scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const key = new THREE.DirectionalLight(0xffffff, 0.9);
key.position.set(15, 40, 10);
scene.add(key);
const fill = new THREE.DirectionalLight(0x90a8d0, 0.35);
fill.position.set(-20, 25, -15);
scene.add(fill);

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

// Debug overlay group (only visible from debug cam).
const debugGroup = new THREE.Group();
debugGroup.visible = false;
scene.add(debugGroup);

// ---------------------------------------------------------------------------
// Collision: AABBs from outer perimeter + placed walls
// ---------------------------------------------------------------------------

interface AABB { minX: number; maxX: number; minZ: number; maxZ: number; }

let collisionAABBs: AABB[] = [];

function buildCollision(room: RoomTemplate3D): AABB[] {
  const W = room.width * CELL;
  const H = room.height * CELL;
  const T = WALL_THICKNESS;
  const aabbs: AABB[] = [];

  // Outer perimeter — always solid in Phase 9 since there's nowhere to
  // teleport to anyway. Phase 10 will cut openings at doorways.
  aabbs.push({ minX: -T, maxX: 0, minZ: -T, maxZ: H + T });    // West
  aabbs.push({ minX: W, maxX: W + T, minZ: -T, maxZ: H + T }); // East
  aabbs.push({ minX: -T, maxX: W + T, minZ: -T, maxZ: 0 });    // North
  aabbs.push({ minX: -T, maxX: W + T, minZ: H, maxZ: H + T }); // South

  // Per-cell wall placements.
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      for (const p of room.cells[y]![x]!) {
        const e = getEntry(p.entryId);
        if (!e || e.kind !== 'wall') continue;
        const x0 = x * CELL, x1 = (x + 1) * CELL;
        const z0 = y * CELL, z1 = (y + 1) * CELL;
        switch (p.rotation) {
          case 0: aabbs.push({ minX: x0, maxX: x1, minZ: z0 - T / 2, maxZ: z0 + T / 2 }); break;
          case 1: aabbs.push({ minX: x1 - T / 2, maxX: x1 + T / 2, minZ: z0, maxZ: z1 }); break;
          case 2: aabbs.push({ minX: x0, maxX: x1, minZ: z1 - T / 2, maxZ: z1 + T / 2 }); break;
          case 3: aabbs.push({ minX: x0 - T / 2, maxX: x0 + T / 2, minZ: z0, maxZ: z1 }); break;
        }
      }
    }
  }
  return aabbs;
}

function circleHitsAABB(cx: number, cz: number, r: number, b: AABB): boolean {
  const qx = Math.max(b.minX, Math.min(cx, b.maxX));
  const qz = Math.max(b.minZ, Math.min(cz, b.maxZ));
  const dx = cx - qx;
  const dz = cz - qz;
  return dx * dx + dz * dz < r * r;
}

function anyHit(cx: number, cz: number, r: number): boolean {
  for (const b of collisionAABBs) if (circleHitsAABB(cx, cz, r, b)) return true;
  return false;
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

function loadRobot(): void {
  const loader = new GLTFLoader();
  loader.load(ROBOT_URL, (gltf) => {
    const m = gltf.scene;
    // Measure to offset feet to Y=0.
    const box = new THREE.Box3().setFromObject(m);
    m.position.y -= box.min.y;
    // Put the whole model on the player layer.
    m.traverse((n) => n.layers.set(LAYER_PLAYER));
    robotModel = m;
    scene.add(m);
  });
}

function syncRobot(): void {
  if (!robotModel) return;
  robotModel.position.x = player.position.x;
  robotModel.position.z = player.position.z;
  robotModel.rotation.y = player.yaw + Math.PI; // model faces -Z, walk forward = -Z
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
    refreshStatus();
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

document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === $canvas;
  $overlayLock.classList.toggle('hidden', pointerLocked);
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

  const speed = WALK_SPEED * (keysDown.has('shift') ? SPRINT_MULT : 1);
  const step = speed * dt;

  // Yaw-relative forward / right. Camera default forward = -Z; after a
  // yaw rotation Y by `yaw`, world-forward = (-sin(yaw), 0, -cos(yaw)).
  const sin = Math.sin(player.yaw);
  const cos = Math.cos(player.yaw);
  const fx = -sin, fz = -cos;
  const rx = cos,  rz = -sin;

  let dx = (fx * mz + rx * mx) * step;
  let dz = (fz * mz + rz * mx) * step;

  // Per-axis slide: try X first, then Z, reverting whichever would
  // intersect a wall. This lets the player skim a wall instead of getting
  // pinned when moving diagonally into it.
  if (!anyHit(player.position.x + dx, player.position.z, PLAYER_RADIUS)) {
    player.position.x += dx;
  }
  if (!anyHit(player.position.x, player.position.z + dz, PLAYER_RADIUS)) {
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

const assets = new AssetCache({
  onAssetLoaded: () => {
    // A GLB / variant texture finished loading. Rebuild so placeholders are
    // replaced by the real mesh. Cheap because subsequent loads are cached.
    if (currentRoom) buildRoomScene(currentRoom);
  },
});

let currentRoom: RoomTemplate3D | null = null;

function buildRoomScene(room: RoomTemplate3D): void {
  // Tear down previous room.
  while (worldGroup.children.length > 0) {
    const c = worldGroup.children[0]!;
    worldGroup.remove(c);
  }
  while (debugGroup.children.length > 0) {
    const c = debugGroup.children[0]!;
    debugGroup.remove(c);
  }

  // Floor backdrop in case modules don't fully cover.
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(room.width * CELL, room.height * CELL),
    new THREE.MeshStandardMaterial({ color: 0x2c2f38, roughness: 1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((room.width * CELL) / 2, -0.01, (room.height * CELL) / 2);
  worldGroup.add(floor);

  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      for (const p of room.cells[y]![x]!) {
        const e = getEntry(p.entryId);
        if (!e) continue;
        const obj = assets.instantiateEntry(e);
        if (e.kind === 'module') placeModule(obj, x, y, p, e);
        else if (e.kind === 'wall') placeWall(obj, x, y, p);
        if (p.tex !== 0 && (room.kit === 'dungeon' || room.kit === 'space')) {
          assets.applyTextureVariant(obj, room.kit, p.tex);
        }
        worldGroup.add(obj);
      }
    }
  }

  for (const d of room.decos) {
    const e = getEntry(d.entryId);
    if (!e) continue;
    const obj = assets.instantiateEntry(e);
    placeDeco(obj, d);
    worldGroup.add(obj);
  }

  buildDebugOverlay(room);
}

function buildDebugOverlay(room: RoomTemplate3D): void {
  const W = room.width * CELL;
  const H = room.height * CELL;

  // Outer perimeter outline (red).
  const outerGeom = new THREE.BoxGeometry(W + 0.4, 0.05, H + 0.4);
  const outerEdges = new THREE.EdgesGeometry(outerGeom);
  const outer = new THREE.LineSegments(outerEdges, new THREE.LineBasicMaterial({ color: 0xd96b6b }));
  outer.position.set(W / 2, EYE_HEIGHT + 6, H / 2);
  debugGroup.add(outer);
  outerGeom.dispose();

  // Wall AABBs (cyan).
  for (const b of collisionAABBs) {
    const dx = b.maxX - b.minX;
    const dz = b.maxZ - b.minZ;
    const g = new THREE.BoxGeometry(dx, 0.05, dz);
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(g),
      new THREE.LineBasicMaterial({ color: 0x6ea8ff }),
    );
    lines.position.set((b.minX + b.maxX) / 2, EYE_HEIGHT + 6, (b.minZ + b.maxZ) / 2);
    debugGroup.add(lines);
    g.dispose();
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
    if (!anyHit(wx, wz, PLAYER_RADIUS)) return new THREE.Vector3(wx, 0, wz);
  }
  // Fallback: room centre.
  return new THREE.Vector3((room.width * CELL) / 2, 0, (room.height * CELL) / 2);
}

async function openRoom(id: string): Promise<void> {
  $status.textContent = `loading ${id}…`;
  try {
    const room = await loadRoom3D(id);
    currentRoom = room;
    collisionAABBs = buildCollision(room);
    buildRoomScene(room);
    const spawn = findSpawn(room);
    player.position.copy(spawn);
    player.yaw = 0;
    player.pitch = 0;
    syncCamera();
    frameDebugCam(room);
    refreshStatus();
    // Update the URL so reload preserves the choice without forcing a nav.
    const url = new URL(window.location.href);
    url.searchParams.set('room', id);
    window.history.replaceState({}, '', url.toString());
  } catch (err) {
    $status.textContent = `load failed: ${(err as Error).message}`;
  }
}

function refreshStatus(): void {
  const r = currentRoom;
  if (!r) return;
  const camLabel = usingDebugCam ? 'debug' : 'fps';
  $status.textContent = `room: ${r.id} · ${r.width}×${r.height} ${r.kit} · cam: ${camLabel}`;
}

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
function tick(now: number): void {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  updateMovement(dt);
  syncCamera();
  syncRobot();

  renderer.render(scene, usingDebugCam ? debugCam : fpsCam);
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot(): Promise<void> {
  resize();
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

  $roomSelect.innerHTML = '';
  for (const id of ids) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = id;
    $roomSelect.appendChild(opt);
  }
  $roomSelect.onchange = () => void openRoom($roomSelect.value);

  const url = new URL(window.location.href);
  const wanted = url.searchParams.get('room');
  const initial = wanted && ids.includes(wanted) ? wanted : ids[0]!;
  $roomSelect.value = initial;

  await openRoom(initial);
  requestAnimationFrame(tick);
}

void boot();
