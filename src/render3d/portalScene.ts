// Portal scene manager — RENDER-TO-TEXTURE variant.
//
// Owns:
//   - one prebuilt THREE.Group per room instance in the active maze (built
//     once at maze generation time, asset rebuilds happen in place)
//   - per-frame computation of the visible portal TREE via depth-bounded
//     DFS through doorways, with LOS chain pruning (a candidate doorway
//     at depth N is only entered if the camera-to-doorway line passes
//     through every prior doorway in the chain)
//   - a pool of WebGLRenderTargets (one per visible portal) and a pool of
//     quad meshes (one per portal opening), reused frame-over-frame
//   - the actual render: deepest portals first into their RTs, root to the
//     supplied target (typically the screen). Inside each render, the
//     child portals appear as quads whose shader samples the child's RT
//     by screen-space UVs — alignment is exact because the child's RT was
//     drawn with a virtual camera placed at `T_inverse · playerCam`, so
//     it shares the player camera's projection and the doorway opening
//     ends up at the same screen pixels in both views.
//
// Trade-off vs. clip planes: each visible portal costs one full render
// call (same as before), but no clip-plane shader recompiles between
// passes, no global render state pollution between passes, and self-
// contained per-portal depth buffers — eliminates the "dark frame"
// failure mode where shared state leaked between passes.
//
// Self-in-loop (rendering the player model inside a portal that loops
// back to the player's own room) is a follow-up. For now the robot is
// only visible from the debug camera.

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
import {
  doorwayOnRoom3D,
  openDoorwaysFor3D,
  partnerOf3D,
  roomById3D,
  type Maze3D,
} from '../core3d/mazeGraph3d';

import {
  doorRectLocal,
  doorRectWorld,
  lineThroughRect,
  portalLocalTransform,
  sampleRectInterior,
  type DoorRect,
} from './portalGeom';
import type { DoorwayDef } from '../core/doorway';

const FLOOR_COLOR = 0x2c2f38;
// Ceiling height — sits just below the wall tops (~4.15m for Kenney
// modules) so the templated ceiling integrates with the wall trim.
const CEILING_HEIGHT = 4.0;

// Doorway quad shader. Samples the child portal's RT using screen-space
// UVs derived from the vertex clip position. Because the RT was rendered
// with the same projection matrix as the parent's camera, the doorway
// opening ends up at the same screen pixels in both — sampling by
// screen-UV reads exactly the right portion of the RT.
const PORTAL_VERT = `
  varying vec4 vClip;
  void main() {
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vClip = clip;
    gl_Position = clip;
  }
`;
const PORTAL_FRAG = `
  uniform sampler2D map;
  // When this quad is being drawn into the canvas (sRGB framebuffer)
  // we need to encode the sampled linear value to sRGB so the display
  // shows it at the right brightness. When the quad is drawn INTO a
  // portal RT (LinearSRGB framebuffer, used by nested portals) we
  // MUST emit the linear value as-is — encoding here AND at the
  // canvas pass would compound, so each nesting depth would end up
  // visibly brighter than the last. The renderer flips this uniform
  // per pass via setupQuad().
  uniform bool encodeOutput;
  varying vec4 vClip;

  vec3 linearToSRGB(vec3 c) {
    return mix(
      pow(c, vec3(0.41666)) * 1.055 - 0.055,
      c * 12.92,
      vec3(lessThanEqual(c, vec3(0.0031308)))
    );
  }

  void main() {
    vec2 ndc = vClip.xy / vClip.w;
    vec2 uv = ndc * 0.5 + 0.5;
    vec4 col = texture2D(map, uv);
    if (encodeOutput) col.rgb = linearToSRGB(col.rgb);
    gl_FragColor = col;
  }
`;

// One node in the recursive portal tree. The root represents the player's
// current room (rendered to the supplied render target — typically the
// screen); each child is a partner room visible through one of the
// parent's doorways. `cumulativeTransform` is the chain of portal
// transforms from root down to this node, used to compute the virtual
// camera position for this node's render.
export interface PortalNode {
  roomId: number;
  template: RoomTemplate3D;
  depth: number;
  cumulativeTransform: THREE.Matrix4;
  // Doorway in the PARENT's room that we came through (in parent-local
  // coords). Used to position the quad in the parent's render. Null at
  // root.
  parentDoor: DoorwayDef | null;
  // Doorway in THIS room that connects back to parent — skipped in the
  // recursion so we don't bounce straight back.
  enteredVia: string | null;
  // Chain of world-space doorway rects from root down to (but not
  // including) this node's parent doorway. Used for LOS pruning when
  // expanding further.
  chain: DoorRect[];
  children: PortalNode[];
  // Stable identifier for this exact tree position. Same path → same
  // cache key → same persistent RT across frames. Without it the
  // self-loop trick can't reach back to the previous frame's content.
  pathKey: string;
  // If non-null, this node is a self-loop terminator: an ancestor with
  // the same roomId was found during expansion. Don't render this node
  // and don't recurse into it; its parent's portal quad samples
  // `rtCache.get(loopAncestorKey)` instead — which holds the previous
  // frame's render of the ancestor, since DFS post-order means we read
  // the cached RT before the ancestor overwrites it this frame. That's
  // what makes the visible recursion deepen by one per frame.
  loopAncestorKey: string | null;
}

export interface PortalRenderOptions {
  maxDepth: number;
  losSampleN: number;
}

export class PortalScene {
  private roomGroups = new Map<number, THREE.Group>();
  private maze: Maze3D | null = null;

  // Persistent path-keyed RT cache. Allocates on first use, lives across
  // frames so the previous frame's content can be re-sampled by self-loop
  // terminator quads. Entries with keys not used in the current frame's
  // tree are evicted at end of renderTree.
  private rtCache = new Map<string, THREE.WebGLRenderTarget>();
  private rtUsedKeys = new Set<string>();
  private rtWidth = 1024;
  private rtHeight = 1024;

  // Quad pool. Each quad is a 4-vertex 2-triangle mesh whose positions
  // are rewritten per-use to match a specific doorway opening. Material
  // is per-quad (uniforms differ).
  private quadPool: THREE.Mesh[] = [];
  private quadInUse = 0;

  // Virtual camera pool, similarly reused.
  private camPool: THREE.PerspectiveCamera[] = [];
  private camInUse = 0;

  private _scratchMatrix = new THREE.Matrix4();

  // Blit scene used at the end of each frame to copy the root's cached
  // RT to the canvas. We render root to its RT (not directly to canvas)
  // so that loop terminators referencing root have something to sample
  // next frame; the blit is one cheap fullscreen-quad draw to reach
  // pixels.
  private blitScene: THREE.Scene;
  private blitCam: THREE.OrthographicCamera;
  private blitMat: THREE.ShaderMaterial;

  constructor(private worldGroup: THREE.Group, private assets: AssetCache) {
    this.blitScene = new THREE.Scene();
    this.blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.blitMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: null } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        varying vec2 vUv;
        vec3 linearToSRGB(vec3 c) {
          return mix(
            pow(c, vec3(0.41666)) * 1.055 - 0.055,
            c * 12.92,
            vec3(lessThanEqual(c, vec3(0.0031308)))
          );
        }
        void main() {
          gl_FragColor = vec4(linearToSRGB(texture2D(map, vUv).rgb), 1.0);
        }
      `,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blitMat);
    this.blitScene.add(quad);
  }

  // ---------------------------------------------------------------------
  // Maze setup (unchanged behaviour)
  // ---------------------------------------------------------------------

  rebuild(maze: Maze3D): void {
    this.maze = maze;
    while (this.worldGroup.children.length > 0) {
      this.worldGroup.remove(this.worldGroup.children[0]!);
    }
    this.roomGroups.clear();
    for (const inst of maze.rooms) {
      const g = this.buildOne(inst.template);
      g.visible = false;
      g.matrixAutoUpdate = false;
      this.roomGroups.set(inst.id, g);
      this.worldGroup.add(g);
    }
  }

  private buildOne(room: RoomTemplate3D): THREE.Group {
    const group = new THREE.Group();
    group.userData.roomId = room.id;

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

    // Ceiling — tile the kit's template-floor across every cell at
    // CEILING_HEIGHT, flipped 180° around X so the textured face is -Y.
    const ceilingEntry = getEntry(`${room.kit}:template-floor`);
    if (ceilingEntry) {
      for (let y = 0; y < room.height; y++) {
        for (let x = 0; x < room.width; x++) {
          const obj = this.assets.instantiateEntry(ceilingEntry);
          obj.position.set(x * CELL + CELL / 2, CEILING_HEIGHT, y * CELL + CELL / 2);
          obj.rotation.x = Math.PI;
          obj.userData.kind = 'ceiling';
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
  // RT / quad / camera pools
  // ---------------------------------------------------------------------

  // Resize the RT cache. Called from the canvas resize handler so portal
  // textures match screen resolution. Drops the entire cache; entries are
  // recreated on next acquire at the new size. One-frame visible cost
  // (everything black until rendered), accepted since resize is rare.
  setRTSize(width: number, height: number): void {
    if (width === this.rtWidth && height === this.rtHeight) return;
    this.rtWidth = Math.max(1, Math.floor(width));
    this.rtHeight = Math.max(1, Math.floor(height));
    for (const rt of this.rtCache.values()) rt.dispose();
    this.rtCache.clear();
  }

  private acquireRTForKey(key: string): THREE.WebGLRenderTarget {
    const existing = this.rtCache.get(key);
    if (existing) return existing;
    const rt = new THREE.WebGLRenderTarget(this.rtWidth, this.rtHeight, {
      depthBuffer: true,
      stencilBuffer: false,
      type: THREE.UnsignedByteType,
      generateMipmaps: false,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
    });
    // Linear color space — see the encodeOutput uniform in the portal
    // shader for why intermediate RTs MUST stay linear (compounding
    // sRGB encodes at each depth would brighten each level).
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this.rtCache.set(key, rt);
    return rt;
  }

  private acquireQuad(): THREE.Mesh {
    if (this.quadInUse < this.quadPool.length) {
      return this.quadPool[this.quadInUse++]!;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 3), 3));
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: null },
        encodeOutput: { value: false },
      },
      vertexShader: PORTAL_VERT,
      fragmentShader: PORTAL_FRAG,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false; // 4 vertices in arbitrary positions — bound calc isn't worth it
    this.quadPool.push(mesh);
    this.quadInUse++;
    return mesh;
  }

  private acquireCam(): THREE.PerspectiveCamera {
    let cam: THREE.PerspectiveCamera;
    if (this.camInUse < this.camPool.length) {
      cam = this.camPool[this.camInUse++]!;
    } else {
      cam = new THREE.PerspectiveCamera();
      cam.matrixAutoUpdate = false;
      this.camPool.push(cam);
      this.camInUse++;
    }
    // Reset layers to the default (only layer 0). Cams are pooled and
    // reused across frames, and we let the caller enable extra layers
    // per pass — e.g. layer 1 for self-loop renders that should include
    // the player model. Without this reset, last frame's layer-1 enable
    // would leak into this frame's non-loop passes.
    cam.layers.set(0);
    return cam;
  }

  private resetPerFramePools(): void {
    this.quadInUse = 0;
    this.camInUse = 0;
    this.rtUsedKeys.clear();
  }

  // Evict cache entries whose path keys weren't visited this frame —
  // they represent portals that just went out of view (player turned,
  // teleported, regenerated the maze, etc.) and would otherwise hang on
  // to GPU memory forever.
  private evictUnusedRTs(): void {
    for (const [key, rt] of this.rtCache) {
      if (!this.rtUsedKeys.has(key)) {
        rt.dispose();
        this.rtCache.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Tree build
  // ---------------------------------------------------------------------

  // Build the visible portal tree from the player's current room. DFS-style
  // recursive expansion bounded by `maxDepth`, with LOS chain pruning
  // identical in spirit to the clip-plane version: a candidate doorway is
  // only entered if the line from camera to ANY of its sample points
  // crosses every doorway already on the chain.
  buildTree(
    currentRoomId: number,
    cameraPos: THREE.Vector3,
    opts: PortalRenderOptions,
  ): PortalNode | null {
    if (!this.maze) return null;
    const room = roomById3D(this.maze, currentRoomId);
    if (!room) return null;

    const root: PortalNode = {
      roomId: currentRoomId,
      template: room.template,
      depth: 0,
      cumulativeTransform: new THREE.Matrix4(),
      parentDoor: null,
      enteredVia: null,
      chain: [],
      children: [],
      pathKey: `room:${currentRoomId}`,
      loopAncestorKey: null,
    };
    this.expandNode(root, cameraPos, opts, [root]);
    return root;
  }

  // `chainNodes` is the list of ancestors from root down to `node`
  // (inclusive). We need it to detect self-loops (does the partner's
  // roomId already appear up the chain?) and to assemble each child's
  // path key.
  private expandNode(
    node: PortalNode,
    cameraPos: THREE.Vector3,
    opts: PortalRenderOptions,
    chainNodes: PortalNode[],
  ): void {
    if (node.depth >= opts.maxDepth || !this.maze) return;
    for (const door of openDoorwaysFor3D(this.maze, node.roomId)) {
      if (node.enteredVia === door.id) continue;

      const worldRect = doorRectWorld(doorRectLocal(node.template, door), node.cumulativeTransform);
      if (node.chain.length > 0 && !this.anySampleVisible(cameraPos, worldRect, node.chain, opts.losSampleN)) continue;

      const partner = partnerOf3D(this.maze, node.roomId, door.id);
      if (!partner) continue;
      const partnerInst = roomById3D(this.maze, partner.roomId);
      if (!partnerInst) continue;
      const partnerDoor = doorwayOnRoom3D(partnerInst, partner.doorwayId);
      if (!partnerDoor) continue;

      const local = portalLocalTransform(node.template, door, partnerInst.template, partnerDoor);
      const childCum = new THREE.Matrix4().multiplyMatrices(node.cumulativeTransform, local);
      const childPathKey = `${node.pathKey}|${node.roomId}:${door.id}`;

      // Self-loop detection. If the partner room is already somewhere
      // up the chain, this child is a self-loop terminator: don't
      // recurse, just mark which ancestor's RT it should sample. The
      // ancestor's cached RT (rendered next this frame, AFTER us in
      // post-order) will hold last frame's content at the time the
      // parent's portal quad samples it — giving the recursion that
      // deepens by one each frame.
      let loopKey: string | null = null;
      for (const a of chainNodes) {
        if (a.roomId === partner.roomId) {
          loopKey = a.pathKey;
          break;
        }
      }

      const child: PortalNode = {
        roomId: partner.roomId,
        template: partnerInst.template,
        depth: node.depth + 1,
        cumulativeTransform: childCum,
        parentDoor: door,
        enteredVia: partner.doorwayId,
        chain: [...node.chain, worldRect],
        children: [],
        pathKey: childPathKey,
        loopAncestorKey: loopKey,
      };
      if (loopKey === null) {
        this.expandNode(child, cameraPos, opts, [...chainNodes, child]);
      }
      node.children.push(child);
    }
  }

  private anySampleVisible(
    cam: THREE.Vector3, rect: DoorRect, chain: DoorRect[], n: number,
  ): boolean {
    const samples = sampleRectInterior(rect, n);
    sampleLoop: for (const s of samples) {
      for (const r of chain) if (!lineThroughRect(cam, s, r)) continue sampleLoop;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------

  // Walks the tree post-order: render every child's RT before rendering
  // its parent. The root's render goes to the caller-supplied target
  // (typically null = screen). The caller should clear that target first
  // and manage renderer.autoClear; this method only sets render targets,
  // not clear state, between passes.
  renderTree(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    playerCam: THREE.PerspectiveCamera,
    root: PortalNode,
    rootTarget: THREE.WebGLRenderTarget | null,
    beforePass?: (node: PortalNode, cam: THREE.PerspectiveCamera) => void,
  ): void {
    this.resetPerFramePools();
    // Save & restore renderer state we mutate so the caller can keep
    // its own clear color / autoClear contract elsewhere (debug pass,
    // post effects, etc.).
    const savedClearColor = new THREE.Color();
    renderer.getClearColor(savedClearColor);
    const savedClearAlpha = renderer.getClearAlpha();
    const savedAutoClear = renderer.autoClear;
    renderer.autoClear = true; // each render call clears its own target

    // Route the root through its OWN cached RT (instead of writing
    // directly to the caller's target) so that next frame's loop
    // terminators referencing root.pathKey have something to sample.
    // Then blit that RT to the actual rootTarget — a cheap one-quad
    // pass that handles the linear→sRGB encode for canvas output.
    const rootRT = this.acquireRTForKey(root.pathKey);
    this.renderNode(renderer, scene, root, playerCam, rootRT, beforePass);

    this.blitMat.uniforms.map!.value = rootRT.texture;
    renderer.setRenderTarget(rootTarget);
    renderer.render(this.blitScene, this.blitCam);

    renderer.setRenderTarget(null);
    renderer.setClearColor(savedClearColor, savedClearAlpha);
    renderer.autoClear = savedAutoClear;
    this.evictUnusedRTs();
  }

  private renderNode(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    node: PortalNode,
    playerCam: THREE.PerspectiveCamera,
    target: THREE.WebGLRenderTarget | null,
    beforePass?: (node: PortalNode, cam: THREE.PerspectiveCamera) => void,
  ): void {
    // Camera for THIS node's render. Root uses the player's actual
    // camera; nested nodes use a virtual camera at `inverse(childCum)
    // · playerCam.matrixWorld` — the position the player would occupy
    // expressed in the child's local frame.
    const cam = node.depth === 0
      ? playerCam
      : this.makeVirtualCam(playerCam, node.cumulativeTransform);

    // Mark THIS node's path as in-use so the cache eviction keeps its RT
    // around for next frame even if children are loop terminators.
    this.rtUsedKeys.add(node.pathKey);

    // Render non-loop children first so their RTs are populated by the
    // time this node composites them via portal quads. Loop-terminator
    // children skip the render — they share an ancestor's cached RT.
    for (const child of node.children) {
      this.rtUsedKeys.add(child.pathKey);
      if (child.loopAncestorKey !== null) {
        this.rtUsedKeys.add(child.loopAncestorKey); // keep ancestor alive too
        continue;
      }
      const childRT = this.acquireRTForKey(child.pathKey);
      this.renderNode(renderer, scene, child, playerCam, childRT, beforePass);
    }

    // Set up this node's render: only its room group visible.
    for (const g of this.roomGroups.values()) g.visible = false;
    const myGroup = this.roomGroups.get(node.roomId);
    if (myGroup) {
      myGroup.matrix.identity();
      myGroup.updateMatrixWorld(true);
      myGroup.visible = true;
    }

    // Add a portal quad for each visible child portal. The texture
    // sampled is either the child's just-rendered RT (regular child) or
    // the ancestor's cached RT held over from last frame (loop
    // terminator — the ancestor renders AFTER us in this frame's DFS,
    // so the cache holds prev-frame content at this moment, which is
    // exactly what produces the +1-depth-per-frame infinite effect).
    //
    // Every render in renderTree now targets a Linear RT (the canvas
    // pass happens later in the blit), so portal quads always emit
    // linear — encodeOutput is uniformly false. The blit material does
    // the final linear → sRGB encode on its way to the canvas.
    const addedQuads: THREE.Mesh[] = [];
    for (const child of node.children) {
      if (!child.parentDoor) continue;
      // Skip a quad that would read the RT we're currently writing to.
      // Happens only for direct self-references (terminator's loop
      // ancestor == its own parent), which arise when one of a room's
      // doorways is paired to another doorway in the same room. WebGL
      // forbids read+write of the same texture; skip to keep behaviour
      // defined. Visually this loses the loop for that one doorway,
      // but it's a rare maze topology.
      if (child.loopAncestorKey !== null && child.loopAncestorKey === node.pathKey) continue;
      const sourceRT = child.loopAncestorKey !== null
        ? this.rtCache.get(child.loopAncestorKey)
        : this.rtCache.get(child.pathKey);
      if (!sourceRT) continue; // self-loop on first frame: ancestor's RT not yet allocated
      const quad = this.acquireQuad();
      this.setupQuad(quad, node.template, child.parentDoor, sourceRT.texture, false);
      scene.add(quad);
      addedQuads.push(quad);
    }

    // For nested RT renders the cleared color doesn't matter as long as
    // Every renderNode call goes to a Linear RT now (the canvas pass is
    // a separate blit). Clear to opaque black so any pixel not covered
    // by geometry reads as "void" through the blit.
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);
    beforePass?.(node, cam);
    renderer.render(scene, cam);

    for (const quad of addedQuads) scene.remove(quad);
  }

  // Virtual camera for rendering a child node's room. The child room's
  // group sits at identity during its render, and the player camera in
  // that frame is at `inverse(child.cumulativeTransform) · playerCam.
  // matrixWorld`. Same projection matrix as the player camera so the
  // doorway opening lands on the same screen pixels in both views —
  // which is what makes screen-UV sampling of the resulting RT line up
  // exactly inside the parent's portal quad.
  private makeVirtualCam(
    playerCam: THREE.PerspectiveCamera,
    childCum: THREE.Matrix4,
  ): THREE.PerspectiveCamera {
    const cam = this.acquireCam();
    cam.fov = playerCam.fov;
    cam.aspect = playerCam.aspect;
    cam.near = playerCam.near;
    cam.far = playerCam.far;
    cam.updateProjectionMatrix();

    playerCam.updateMatrixWorld(true);
    const inv = this._scratchMatrix.copy(childCum).invert();
    cam.matrix.copy(playerCam.matrixWorld).premultiply(inv);
    cam.matrix.decompose(cam.position, cam.quaternion, cam.scale);
    cam.matrixWorld.copy(cam.matrix); // matrixAutoUpdate=false; bypass the scene-graph update
    return cam;
  }

  private setupQuad(
    quad: THREE.Mesh,
    room: RoomTemplate3D,
    door: DoorwayDef,
    texture: THREE.Texture,
    encodeOutput: boolean,
  ): void {
    const rect = doorRectLocal(room, door);
    const c0 = rect.origin;
    const c1 = c0.clone().add(rect.uAxis);
    const c2 = c1.clone().add(rect.vAxis);
    const c3 = c0.clone().add(rect.vAxis);
    const pos = quad.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, c0.x, c0.y, c0.z);
    pos.setXYZ(1, c1.x, c1.y, c1.z);
    pos.setXYZ(2, c2.x, c2.y, c2.z);
    pos.setXYZ(3, c3.x, c3.y, c3.z);
    pos.needsUpdate = true;
    const uniforms = (quad.material as THREE.ShaderMaterial).uniforms;
    if (uniforms.map) uniforms.map.value = texture;
    if (uniforms.encodeOutput) uniforms.encodeOutput.value = encodeOutput;
  }
}
