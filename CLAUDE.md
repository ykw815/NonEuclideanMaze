# Non-Euclidean Maze Prototype

> **Working agreement (read first):** this file is the durable plan. Whenever a
> decision changes, a scope item moves in or out, a phase finishes, or anything
> non-trivial about structure shifts, update this file in the same change. The
> goal is that any future session (after context compaction or a fresh start)
> can read CLAUDE.md and pick up without losing context. Commit the doc update
> with the code change that triggered it.

## Concept

A maze whose topology cannot be embedded in flat space. The maze is built from a
pool of pre-designed rectangular rooms. At generation time, a subset is selected
and their doorways are paired 1-to-1 at random, producing a connected graph that
is impossible to lay out without overlap. Only the rooms the player can currently
see are rendered, so the player perceives a consistent walkable world even though
no global layout exists.

Two renderers for the same underlying logic:

- **2D top-down** with line-of-sight masking, player centered on screen.
- **3D first-person** with portal-aligned room placement.

The point of the prototype is to evaluate how the mechanic *feels* in each form
and decide whether to include it in a larger game, and if so, which view.

## Current Status

Phases 0–11 done (tagged `v1.0`). Phase 12 (2D spray-can) + Phase 13 (3D
spray-can) done. Phase 14 (2D button-run quest) + Phase 15 (3D button-run
quest) done. The prototype's quest layer is complete on both renderers.

| Phase | State        | Notes                                                  |
| ----- | ------------ | ------------------------------------------------------ |
| 0–5   | ✅ done      | 2D: editor, 21 rooms, renderer, maze generator, portal recursion with LOS pruning |
| 6     | ✅ done      | 3D asset manifests: dungeon + space + furniture kits, kinds = module/wall/deco |
| 7     | ✅ done      | 3D editor: live three.js top-down + orbit preview, module/wall/deco placement, tex variants, doorways |
| 8     | ✅ done      | 26 rooms authored under `rooms3d/` (mix of dungeon + space kits) |
| 9     | ✅ done      | 3D renderer baseline: single room, FPS pointer-lock, BVH mesh collision, robot model, Ctrl+Shift+D debug top-down |
| 10    | ✅ done      | 3D maze generator (no NESW typing) + doorway-plane teleport with yaw rotation |
| 11    | ✅ done      | Portal rendering: prebuilt per-room groups, depth-bounded BFS with LOS chain pruning, multi-pass render with global clip planes per pass, portal-continuity teleport, self-in-loop via layer toggle. **RTT alternative tried and reverted — see Decisions** |
| 12    | ✅ done      | Spray-can (2D): tinted #618 marks per instance, hold Space, 1-6/Q color |
| 13    | ✅ done      | Spray-can (3D): LMB raycast (hold=trail), InstancedMesh quads per room group, 1-6/Q color, floor-plane default, **sprays through portals** (LOS-gated) |
| 14    | ✅ done      | Button-run quest (2D): switch/exit special rooms, free-first + random chain, per-leg timer, URL-param difficulty, win state |
| 15    | ✅ done      | Button-run quest (3D): shared `quest.ts` via `QuestMazeView`, procedural switch/exit markers, proximity activation, same URL-param difficulty + win overlay |

## Goals

- Validate that the non-Euclidean mechanic is fun / interesting to navigate.
- Compare 2D top-down vs 3D first-person for feel and legibility.
- Build only the smallest set of features needed to make that judgement.

> **Audience update (2026-05):** the prototype is now also a public-facing
> demo we plan to share with the Discord community — both for marketing and
> to gather feedback on the mechanic, 2D-vs-3D preference, room-count vs
> difficulty, and what gameplay element (puzzle, enemy, …) to layer on top.

> **Scope update (2026-05):** the core mechanic survived the prototype, so the
> deferred gameplay layer is now in scope — a quest that *forces the player to
> mentally map the maze graph*, plus a spray-can for marking. See "Quest / Goal
> Mechanic" below. This is the focus of Phases 12–15.

Explicitly **not** goals for the prototype:

- Final game-loop, narrative, scoring/leaderboards.
- Enemies, NPCs, sound.

## Decisions (locked in)

| Topic              | Choice                                                    |
| ------------------ | --------------------------------------------------------- |
| Build order        | 2D first, then 3D                                         |
| Project structure  | Single repo, shared logic core, two renderers             |
| Language           | TypeScript                                                |
| Build tool         | Vite (`base: './'` — relative URLs, subpath hosting)    |
| 3D library         | three.js                                                  |
| 2D rendering       | Canvas2D                                                  |
| Movement           | Free movement, WASD + mouse, not grid-based               |
| Room shape         | All rectangular                                           |
| 2D room orientation| Fixed (no rotation); doors are typed N/S/E/W              |
| 3D room orientation| Free rotation (door types not needed)                     |
| Room authoring     | Custom in-browser editor (built as part of the project)   |
| Editor save path   | PUT to dev-only Vite middleware → writes `rooms/<id>.json`|
| Cell model         | Every interior cell stores a tile id + a walkable flag. No separate "floor" vs "decoration" concept |
| Stored W × H       | INTERIOR dims only. Perimeter is editor chrome, not data  |
| Perimeter at runtime | Zero-width: adjacent rooms share the perimeter at their seam |
| Editor clicks      | Left-click interior = paint tile · right-click = toggle walkable · click perimeter = toggle doorway |
| 2D art             | Kenney 1-bit pack, `colored_packed.png` tilesheet         |
| 3D art             | Kenney modular-dungeon-kit + modular-space-kit + furniture-kit |
| Static asset dir   | `asset/` (Vite `publicDir`), not `public/`                |
| Deployment paths   | All browser URLs via `baseUrl()` + `import.meta.env.BASE_URL`; production build copies `rooms/` + `rooms3d/` into `dist/` with `index.json` lists |
| 3D cell size       | **1 cell = 4 m world units** (matches Kenney's grid)      |
| 3D rotation        | Modules / walls / decos all rotate in 90° steps only (0/1/2/3) |
| 3D module footprint| N × M whole cells. Anchor cell holds placement; covered cells marked occupied. **Multiple placements per cell allowed** (e.g. floor + walls + floor-detail) |
| 3D walls           | Edge-mounted: **rotation picks which cell edge** (0=N, 1=E, 2=S, 3=W). **No auto-wall** — kit has integral walls + corner variants, author seals manually |
| 3D texture variant | Per-placement `tex: 0\|1\|2` indexes one of the kit's 3 colormap textures |
| 3D room kit        | One kit per room, but the maze mixes dungeon + space rooms (biome flip is itself a non-Euclidean cue) |
| 3D deco            | Sub-cell free placement: `(cellX, cellY, ox, oy, height, rotation)`. Editor seeds `height` from manifest's `defaultHeight` (0 floor, 1.5 wall-mounted) |
| 3D vertical        | **Flat maze for the prototype.** No stairs, no multi-floor |
| 3D coords          | **Y up** (three.js standard). X right, Z forward. Cell `cells[y][x]` covers world `X ∈ [x·4, (x+1)·4]`, `Z ∈ [y·4, (y+1)·4]` |
| 3D entry kinds     | **Three only**: `module` (cell-occupying), `wall` (edge-mounted, includes `gate.glb`), `deco` (sub-cell). No locked-door concept |
| 3D doorways        | Declared via editor perimeter chrome (same as 2D). OPEN doorways get no gate mesh. BLOCKED doorways (no partner in this maze) are runtime-sealed with the kit's `template-wall` on that cell edge, so they read as a normal wall and collide (the player can't walk into the void) |
| 3D player model    | `asset/Butter Robot.glb` (~0.93 m, 48 meshes, **no animations**). Yaw root by camera yaw |
| 3D player POV      | First-person. Debug top-down: **Ctrl+Shift+D** runtime toggle (no URL flag — preserves bug state on screen) |
| 3D editor views    | **(a)** top-down orthographic for placement (primary); **(b)** free-orbit perspective preview (read-only) |
| 3D portal render   | **Per-pass global clipping planes** (4 planes from camera + doorway rect, applied via `renderer.clippingPlanes` per recursion pass). Chosen over RTT after RTT trial shipped buggy (see "Reverted approaches") |
| Quest goal         | **Button-run** (in-game "switches"): press a freely-chosen first switch, then a per-attempt **random chain** over the rest within a timed budget, then reach the exit. Switches identified by **color** (≤6). Random chain forces learning every inter-switch path |
| Quest timer        | Per-leg budget = `roomGraphDist(prev → target) / walkSpeed × margin` (Dijkstra over room-center + doorway nodes, see Quest section). No timer before the first press. Fail → idle/reset + redraw chain; maze layout kept (not regenerated) |
| Difficulty         | **No renderer concept** — homepage links pass URL params (`n` rooms, `s` switches, `m` margin, `redraw`). Scales switch count **and** room count together |
| Player speed       | **Uniform, no sprint** (removed both renderers for honest timers). 2D base raised 50% to 6.75 tiles/s; 3D raised 50% to 6 m/s (= 1.5 cells/s for the timer graph) |
| Spray-can marks    | Runtime per-maze-instance state (NOT room-template data). Marks belong to a room *instance* (`RoomInstance.id`) so non-Euclidean loops AND reused templates show them independently. **Non-erasable**, one mark per cell (last wins), **6 colors** (Red/Green/Blue/Cyan/Purple/Yellow) shared with quest buttons. **Space** to spray (hold = trail), **1–6** direct color, **Q** cycles |

## Glossary

- **Room template**: a pre-designed rectangular room with floor/wall tiles and a
  set of doorways. Stored as data, never modified at runtime.
- **Room instance**: an instance of a template placed in an active maze. Multiple
  instances of the same template may exist in one maze (e.g. to close a loop).
- **Doorway**: an opening at the perimeter of a room. There is no physical
  door object; the term "door" is shorthand for "doorway." Every doorway has a
  wall side (N/S/E/W in 2D) and a position along that wall (in *interior*
  coordinates, 0..width-1 for N/S or 0..height-1 for E/W).
- **Connection**: a fixed 1-to-1 pairing between two doorway instances, decided
  at maze generation time. Walking through one side emerges from the other.
- **Maze graph**: nodes are room instances, edges are connections. Always a
  single connected component (generation enforces this).
- **Active visible set**: the rooms currently rendered for the player. Computed
  each frame from position + visibility, bounded by max recursion depth.
- **Tile**: a sprite id into the tilesheet, painted on a single interior cell.
  Each cell holds one tile (or `null`). Visual only — does not imply walkability.
- **Walkable flag**: per-cell boolean. `false` blocks player movement (carves
  internal walls / corridors, e.g. a maze-inside-a-room).
- **Editor perimeter chrome**: the 1-cell frame around the interior in the
  editor only. Not in room data. Click it to toggle a doorway on that side.
- **Module (3D)**: a GLB mesh occupying an N × M block of cells, 90° rotations.
- **Wall (3D)**: edge-mounted GLB in a cell; rotation picks the cell face
  (0=N, 1=E, 2=S, 3=W). May be placed in interior cells to carve sub-shapes.
- **Deco (3D)**: sub-cell prop with `(ox, oy)` meter offset in X/Z, free
  `height` (Y), and 90° rotation. Walls/ceilings are valid mounts.
- **Cell stack (3D)**: each cell holds an ordered list of placements (typically
  one module + 0..4 walls). Stacking allowed for overlay details.
- **Footprint (3D)**: a module's `{ w, h }` in cells. Stored in the manifest.
- **Texture variant (3D)**: per-placement `tex: 0|1|2` indexes the kit's
  colormap (0 = `colormap.png`, 1 = `variation-a`, 2 = `variation-b`).
  Furniture-kit items ignore `tex`.
- **Asset manifest**: per-kit JSON listing every usable GLB with kind,
  footprint, base-Y, default-height, bbox, preview URL. Generated by
  `scripts/build-manifest.mjs`, committed to `src/core3d/manifests/`.

## Core Mechanic Details

### Doorways and connections

- Each room template declares its doorways: side, position-along-wall, width.
- A connection is between two specific doorway instances; fixed for the maze.
- Doorways are open passages — the player walks through seamlessly.
- "Blocked doorway": one with no valid partner. Visually rendered as a wall so
  the player cannot tell it was ever a doorway (with a locked-door sprite in
  2D for legibility).

### Why rooms are typed (N/S/E/W) in 2D

The 2D tileset has side-specific wall art (top vs side vs bottom). Rotating
rooms would break it. So 2D rooms keep their authored orientation, and the
connection rule is: N ↔ S, E ↔ W.

In 3D, rooms rotate freely in world space without breaking art, so this
constraint doesn't apply — any door can pair with any door.

### Perimeter has zero width at runtime

The editor draws a 1-cell perimeter frame so users have something to click for
doorway placement. **That frame is not in the room data.** At runtime,
interiors of connected rooms butt directly together and share a 0-width seam.
The renderer paints the seam walls itself.

Doorway-position coordinates are *interior* coordinates: a north doorway at
`position: 2` opens the wall above interior cell `(2, 0)`.

### Tiles and walkability (2D)

Every interior cell stores **one tile id** (or `null`) and **one walkable
flag**. No separate concept of "floor" vs "wall" vs "decoration" — each is
just a tile id plus a walkable/blocked flag. This is what makes decorated
rooms and internal corridors / mini-mazes expressible with one model.

```ts
interface RoomTemplate {
  id: string;
  width: number;          // INTERIOR width
  height: number;         // INTERIOR height
  tiles: (number | null)[][];   // [y][x], null = blank cell
  walkable: boolean[][];        // [y][x], default true
  doorways: DoorwayDef[];       // positions in interior coords
}
```

### 3D rooms (modules + walls + decos + texture variant)

Different enough from 2D to get their own file (`rooms3d/`) and core module
(`src/core3d/`). Each cell holds a **stack of placements** (typically: a
floor module + 0..4 walls), plus a separate list of **sub-cell decos** with
free X/Z offset, rotation, and Y height.

```ts
type Rotation = 0 | 1 | 2 | 3;

interface RoomTemplate3D {
  id: string;
  width: number;        // cell count along X
  height: number;       // cell count along Z
  kit: 'dungeon' | 'space';
  cells: CellStack[][];                // cells[y][x] — array y is world Z
  decos: DecoPlacement[];
  doorways: DoorwayDef[];              // identical shape to 2D
  // DoorwayDef.side is template-local only — labels which perimeter the
  // doorway sits on for editor UX. The maze generator does NOT use it as
  // a pairing constraint in 3D.
}

type CellStack = CellPlacement[];      // 0..N placements per cell

interface CellPlacement {
  entryId: string;     // manifest key, e.g. 'dungeon:corridor-corner'
  rotation: Rotation;
  tex: 0 | 1 | 2;      // ignored for furniture
}

interface DecoPlacement {
  entryId: string;
  cellX: number; cellY: number;
  ox: number; oy: number;  // sub-cell offset, meters, world X/Z
  height: number;          // world Y, meters
  rotation: Rotation;
}
```

Semantics:

- **Multi-cell modules**: anchor cell holds the placement; covered cells stay
  empty but the editor marks them occupied via a derived mask. Rotations 1/3
  swap the dims.
- **Rotation by kind**: `module` rotates whole mesh; `wall` picks cell face;
  `deco` rotates around its own Y axis.
- **Doorways**: authors must leave the doorway's cell-edge un-walled. No gate
  mesh auto-placed; `gate.glb` is exposed as a decorative `wall` if wanted.
- **No auto-snap** for deco placement — author tunes height manually.

## Quest / Goal Mechanic (Phases 12–15)

The prototype's open question — "is the mechanic fun?" — is answered well enough
to share. The next question is whether a *goal that requires learning the maze*
makes it compelling. Aimless wandering doesn't force the player to build a mental
model; the quest below does.

### Why this design forces mapping

In a non-Euclidean maze there is no spatial map to memorize — only a **graph**
("from the button room, take the red door, then second left"). The quest is
built around randomized button order so the player must learn the path between
*every* pair of buttons, not just one fixed route they can rediscover each run.

### Button-run quest (switches, locked-in)

We call them **switches** in-game (Kenney's switch glyph reads far clearer than
its button glyph), but the mechanic is the planned button-run.

- The maze contains **N switch rooms** and **one exit room** whose door starts
  locked. Switches are identified by **color** (the 6-color spray palette), not
  number — so a player can color-code spray marks to switches. N ≤ 6.
- Each switch room is one of two interchangeable templates (`switch-room`,
  `switch-room-2`, picked at random per instance for visual variety). The
  interactive cell is the one painted with switch tile **#493** (center cell).
  Exit door is exit tile **#552** (locked) / **#551** (open).
- **Free first, then a random chain.** An attempt starts **idle** (no target, no
  timer): the player wanders and presses **any** switch to begin. From then a
  randomly-drawn order over the *remaining* switches is revealed one at a time
  (HUD shows the next target's **color swatch**). Press the shown switch to
  advance; pressing any other switch does nothing. After the **last** switch,
  the target becomes the **exit door** with its own countdown.
- **Activation is by contact** — walking onto the switch's cell presses it
  (edge-triggered: one press per entry). Reaching the unlocked exit cell wins.
- **Per-leg timer**: revealed when its leg begins. Budget =
  `roomGraphDist(prev → target) / walkSpeed × margin`. There is **no timer
  before the first press** (the origin isn't known until the player picks a
  start switch); the first timed leg runs from the chosen start switch to the
  second target.
- **Distance estimate** (cheap, not per-tile A*): Dijkstra over a graph whose
  nodes are each room's **center** + each **open doorway**; within-room edges
  weigh `dist(center, doorwayMidpoint)`, cross-doorway seams weigh 0. So a leg
  routes `startCenter → doorway → (0) → doorway → center → …`. Ignores internal
  room walls — the margin absorbs the slack.
- **Failure** (timer hits zero): back to idle — all switches reset, exit
  relocks, a **new random order** is drawn on the next start press. The maze
  layout does NOT regenerate, so the player keeps the map (and spray marks)
  they've built.
- **Success** (all N pressed in time, then reach the exit): a **You Win**
  overlay with a *Play again* (regenerate) button.

### Difficulty (homepage links → URL params)

There is **no difficulty concept in the renderer** — `index.html` just links to
`2d.html` with query params, so difficulty is purely a set of numbers chosen on
the homepage. Params: `n` total rooms, `s` switch count, `m` per-leg margin,
`redraw=1` to draw normal rooms **with replacement** (repeats) even before the
pool is exhausted. (`redraw=0` still falls back to with-replacement once the
pool runs out.) The exit room is always exactly 1; normal filler = `n - s - 1`.

| Difficulty | Link                                    | Normal + switch + exit |
| ---------- | --------------------------------------- | ---------------------- |
| Easy       | `?n=9&s=2&m=1.6`                         | 6 + 2 + 1              |
| Normal     | `?n=15&s=4&m=1.3`                        | 10 + 4 + 1             |
| Hard       | `?n=25&s=6&m=1.2&redraw=1`               | 18 + 6 + 1             |

Player speed is **uniform** (no sprint) so the budget is honest; 2D base speed
was raised 50% (4.5 → 6.75 tiles/s) when sprint was removed.

### 3D quest (Phase 15) — procedural markers, proximity activation

Same `src/core/quest.ts` state machine + timer, reused via a structural
`QuestMazeView` adapter (so the core no longer imports the 2D `Maze`; each
renderer adapts its own maze). Timer units: 3D passes walkSpeed in **cells/s**
(`moveSpeed_m / 4`) so the cell-based distance graph stays honest.

Locked decisions (chosen over the authored-room alternative):

- **No authored 3D special rooms.** The kits have no button/lever prop, so
  switches/exit are **procedural markers** dropped by the renderer. The 3D
  generator tags `N` random pool instances as switches (color 0..N-1) + 1 as
  exit (never the start room) — post-generation, no template force-inclusion.
- **Switch marker**: a **half-transparent** glowing cylinder tinted to its
  palette color at the switch room's **center cell**, dimmed once pressed
  (see-through so it doesn't block the view / is walk-through). **Exit marker**:
  a solid gate ring at the exit room center, **dark grey (locked) → white
  (unlocked)** — grey/white reads as closed/open without red/green ambiguity.
  Both are
  children of the room `THREE.Group`, so they ride portal/loop transforms and
  are even visible through doorways (re-attached after each scene rebuild, like
  spray marks).
- **Activation by proximity**: walking within ~1.5 m of a switch (or the
  unlocked exit) presses it, edge-triggered — the FPS analog of 2D's
  step-onto-cell. No key (LMB is spray). HUD swatch + countdown + win overlay
  ported from 2D. Difficulty via the same `n/s/m/redraw` URL params + homepage
  links.

### Spray-can (marking)

A tool that leaves **persistent marks** on floors so the player can annotate
routes ("button 2 is through here"). Marks are per-maze-instance runtime state,
not room-template data, and survive room revisits (including non-Euclidean
loops — a mark belongs to a room *instance*).

Locked decisions:

- **Non-erasable** — keep it simple. (No erase tool, no mark cap for now.)
- **6 colors**, indices 0–5: Red, Green, Blue, Cyan, Purple, Yellow. These are
  the same palette the quest buttons use, so a player can color-code marks to
  buttons ("yellow mark = path toward button yellow").
- **One mark per cell, last spray wins** (cell-snapped, bounded memory, reads
  cleanly as a map). Not free sub-cell splats.
- **Input**: hold **Space** to paint a trail of cells as you walk (tap = one
  cell); number keys **1–6** pick the active color directly, **Q** cycles to the
  next color; HUD shows the current swatch. (Space chosen over F — easier to hold
  alongside WASD.)
- **Storage** (shared core, both renderers): `Map<roomInstanceId,
  Map<cellKey, colorIndex>>`. Keyed by *instance* id (`RoomInstance.id`), so two
  reused copies of the same template — used at high difficulty to confuse the
  player — keep independent marks. Cleared on a brand-new maze; kept across a
  quest-fail reset (layout is kept, so marks are too).

- **2D**: spray-mark sprite is tile **#618** (white, in the transparent sheet),
  **tinted** to the active color (6 pre-tinted offscreen canvases built at load
  via `source-in` compositing). Drawn cell-sized in room-local space so portal +
  loop transforms come for free.
- **3D**: **left mouse** sprays under the center crosshair; **hold** to paint a
  continuous line, throttled to ~8 marks/sec. Aim resolves to the flat **floor
  plane** (room-local y=0, bounded to the room footprint) by default — gap-free
  and never culled, so the kit's raised/angled corner pieces don't create dead
  zones — and only falls back to real mesh geometry when the player directly
  faces a near vertical wall. Range capped ~30 m (spans the largest room).
  A center crosshair (tinted to the active color) shows the aim point. Marks are
  surface points (local pos + normal + color), accumulated (not cell-snapped).
  Rendered as **one `InstancedMesh` of camera-agnostic quads per room group**
  (soft radial alphaMap + per-instance color), attached as a child of the room
  group so it rides the per-pass portal/loop transform. Quads use a world-space
  normal offset (~0.15 m, the primary lever) **and** `polygonOffset` so flat
  floor marks survive the depth test at glancing view angles near the player.
  Instancing keeps it **1 draw call per room regardless of mark count** — chosen
  over `DecalGeometry`, whose per-decal geometry + draw call would multiply
  across the portal multi-pass.
- **Spray through portals**: the raycast walks the renderer's visible set, tests
  each visible room at its portal transform, and gates every hit by the same LOS
  doorway-chain test the renderer uses (`lineThroughRect`) — so you can only mark
  what you can actually see through an opening, never a neighbor's wall behind a
  solid wall. Nearest valid hit across all rooms wins; the world hit is converted
  into that room INSTANCE's local frame before storing, so it rides future
  portal/loop transforms. (All rooms' floors share the world-y=0 plane, since
  portal transforms only translate in XZ + rotate around Y.)

### Resolved design points

- **Distance metric for the timer**: decided — room-center + doorway Dijkstra
  (see Quest section), not per-tile A*. Cheap and "close enough" with margin.
- **Authoring switches/exit**: decided — dedicated special templates
  (`switch-room`, `switch-room-2`, `exit-room`) force-included by the generator
  and excluded from the normal pool; interactive cell tagged by tile id
  (#493 switch, #552 exit). `RoomInstance` carries `role`/`switchColor`.

### Still open

- **Spray-can mark cap / erase**: whether marks are unlimited and erasable
  (shipped unlimited + non-erasable for now).

## Project Structure

```
NonEuclideanMaze/
  CLAUDE.md
  package.json
  tsconfig.json
  vite.config.ts            # multi-page build; publicDir: 'asset'
  vite-plugins/
    roomsApi.ts             # dev-only API → rooms/*.json AND rooms3d/*.json
  scripts/
    build-manifest.ts       # extract GLB bboxes → src/core3d/manifests/*.json
  index.html                # landing page
  about.html                # static about/how-to-play/credits page
  editor.html               # 2D room editor
  editor3d.html             # 3D room editor
  2d.html                   # 2D renderer
  3d.html                   # 3D renderer
  asset/                    # Vite publicDir (served at URL root)
    Butter Robot.glb
    kenney_1-bit-pack/
    kenney_modular-dungeon-kit_1.0/
    kenney_modular-space-kit_1.0/
    kenney_furniture-kit/
  src/
    core/                   # SHARED, 2D-flavoured but mostly geometric
      doorway.ts            # types + helpers (coordinate convention here)
      roomTemplate.ts       # RoomTemplate, normalizeRoom, validation, resize
      tileset.ts            # 2D tilesheet metadata
      roomLoader.ts         # fetch + normalize room from /api/rooms
      player.ts             # Player + MazePlayer, collision, doorway crossing
      mazeGraph.ts          # Maze types (RoomInstance role/switchColor) + lookups
      generator.ts          # balanced pairing + 2-opt + union-find; forces special rooms
      quest.ts              # SHARED button-run quest: state machine + room-graph timer estimate
      spray.ts              # SHARED spray-mark layers (2D cells + 3D surface points)
    core3d/                 # SHARED, 3D-specific
      roomTemplate3d.ts     # RoomTemplate3D, CellPlacement, DecoPlacement
      room3dLoader.ts       # fetch + normalize from /api/rooms3d
      manifests/            # generated; dungeon.json, space.json, furniture.json
      manifest.ts           # types + load helper
      generator3d.ts        # simplified pairing (no NESW); assignQuestRoles + forceRedraw
      scene3d.ts            # CELL constant + shared scene helpers
    editor/                 # 2D room designer
    editor3d/               # 3D room designer
    render2d/               # 2D renderer
    render3d/               # 3D renderer (main.ts + portalScene.ts + portalGeom.ts + sprayMarks.ts + questMarkers.ts)
  rooms/                    # 2D room templates (JSON)
  rooms3d/                  # 3D room templates (JSON)
```

Multi-page setup: each HTML at root is a separate Vite entry. `src/core/` and
`src/core3d/` are shared; the two editors and two renderers each get their
own entry but reuse cores. `roomsApi.ts` handles `/api/rooms` (2D) and
`/api/rooms3d` (3D).

## Maze Generation Algorithm (2D)

```
1. Pick K templates from the pool. Sample without replacement while we have
   unused templates (so a maze with K ≤ poolSize uses every room exactly once);
   fall back to with-replacement once the pool is exhausted.
2. Inventory all doorways by type: countN, countS, countE, countW.
3. Balance: randomly block doorways until countN == countS and countE == countW.
4. Random perfect matching: shuffle N/S, pair in order. Same for E/W.
5. Connectivity check via union-find. If single component, done.
6. If disconnected, run 2-opt swaps (same-type pairs) until connected or hit
   iteration limit.
7. If still disconnected, restart from step 3, up to `maxRetries` times.
```

Connections are between specific doorway instances (with position), not
generic N-doors. Multiple instances of the same template are allowed — useful
for door-type balance.

**3D collapses this**: no type constraint, just random perfect matching on
all doorways + connectivity check.

## Rendering Strategy

### 2D (Phases 2–5, done)

Implementation lives in `src/render2d/main.ts`; the code is the source of
truth. Key architectural choices:

- Player centered on screen; world units = tile units; `PIXELS_PER_TILE = 40`.
- Per-axis collision (slide along walls); player radius is ~1 px so single-cell
  doorways aren't a squeeze.
- Open doorways carve a 1-cell walkable extension; when the player crosses the
  perimeter line, swap to partner room and remap `(x, y)` to the partner
  doorway, preserving overshoot.
- **Portal recursion** through each open doorway. Each portal is clipped to a
  triangular frustum from the player through the doorway endpoints. We skip
  the doorway we entered through so straight corridors don't recurse back.
- **LOS chain pruning**: each recursion carries a chain of crossed doorway
  segments; a candidate doorway at depth N is only recursed into if a sample
  inside it is visible through every prior segment.
  - **Non-walkable interior cells DO NOT occlude LOS** (a pillar can be stood
    on/around but is visually see-through). Only outer walls block sight.
- **Post-order DFS** so children paint first; non-Euclidean overlaps get
  covered by the player's room (drawn last).
- **Seeing yourself in a loop**: when recursion lands back on the player's
  current room at depth > 0, draw the player sprite at that looped instance's
  translated origin.
- **Debug overlay** (Ctrl+Shift+D): room bboxes by depth, LOS sample points,
  frustum outlines, player crosshair.
- Blocked doorways: stay solid walls, marked with a locked-door sprite
  (tile #550) on the interior cell so they read differently.
- Player sprite uses `colored-transparent_packed.png` (tile #318) so the
  floor underneath shows through.

### 3D (Phase 11, done)

Same shape as 2D — portal recursion with frustum clipping and LOS chain
pruning — in three.js. Implementation in `src/render3d/{main,portalScene,portalGeom}.ts`.

- **World scale**: 1 cell = 4 m. Player capsule radius ~0.4 m, eye height
  ~1.6 m, walk speed ~4 m/s, sprint 1.8×.
- **Scene composition**: each visible room is a `THREE.Group` placed at a
  doorway-aligned offset (analogous to 2D's `placeOffset`). Loops produce
  multiple groups for the same template.
- **Portal clipping**: 4 clipping planes built from camera position + doorway
  rect, applied globally to the renderer for each recursion pass. (See
  `portalGeom.clipPlanesFromCamera`.) RTT was tried and reverted.
- **LOS chain pruning**: chain of doorway opening rectangles in world space;
  candidate at depth N visible iff a sample passes through every prior rect.
- **Doorway crossing**: when player capsule center passes the doorway plane
  within the opening's footprint, swap `currentRoomId` to the partner and
  apply the inverse portal transform to position + camera yaw (portal-
  continuity teleport).
- **Player model**: `Butter Robot.glb` parented to a node tracking camera yaw.
  No animation. First-person hides it from the main camera via layers
  (model on layer 1; main camera masks layer 1; portal passes don't).
- **Self in loops**: when recursion lands back on the player's current room,
  draw the robot at that translated origin (same logic as 2D).
- **Debug view** (Ctrl+Shift+D): top-down orthographic on the current room +
  visible neighbors, plus overlay of room bboxes by depth and LOS samples.

### Reverted approaches (3D portal)

- **Render-to-texture (RTT) with cross-frame cache** (commits
  `2e1b73a..f91310a`, reverted at `849c273`). Idea was infinite recursion via
  prev-frame RT sampling. In practice: intermittent wrong content, lag behind
  camera moves, nested portals darkened, performance regressed. Kept in git
  history for reference, but clip-plane approach (`phase11-clipplanes` tag)
  is what ships. Tag preserved as the rollback point.

## Phase Plan

| Phase | Output                                                                   |
| ----- | ------------------------------------------------------------------------ |
| 0–11  | done — see Current Status                                                |
| 12    | Spray-can (2D): runtime mark layer, paint on cell, persists per room instance |
| 13    | Spray-can (3D): decal projected onto aimed surface, same persistence model |
| 14    | Button-run quest (2D): switch/exit special rooms, free-first + random-chain timed run, URL-param difficulty, win state. Shared quest core in `src/core/quest.ts` |
| 15    | Button-run quest (3D): same quest logic in first-person; reuse `src/core/quest.ts` |

## Asset Plan

All assets under `asset/` (Vite `publicDir`), served at URL root. CC0 from
kenney.nl.

### 2D — Kenney 1-bit pack

- Path: `asset/kenney_1-bit-pack/`
- Sheets in use: `Tilesheet/colored_packed.png` (opaque, room tiles) and
  `Tilesheet/colored-transparent_packed.png` (sprites that must not occlude:
  player, locked-door icon).
- Dimensions: **784 × 352 px**, tiles **16 × 16**, **no padding** (packed).
- Layout: **49 × 22 = 1078 tiles**. Tile `(col, row)` → pixel `(col*16, row*16)`.
- Note: `Tilesheet.txt` describes the *unpacked* sheet (1px gap). We use the
  packed variant — different math.

### 3D — Kenney modular kits

- Paths: `asset/kenney_modular-dungeon-kit_1.0/`,
  `asset/kenney_modular-space-kit_1.0/`, `asset/kenney_furniture-kit/`.
- Format: **GLB** (`Models/GLB format/*.glb`; furniture-kit uses
  `Models/GLTF format/*.glb` — still binary GLB).
- **Grid**: every module is `N × M` whole 4 m cells. Manifest's
  `footprintCells` is the source of truth. Footprints observed: 1×1, 2×2,
  3×3, 5×3, 5×5.
- **Excluded**: `stairs`, `stairs-wide` (vertical, out of scope); `gate-door`,
  `gate-door-window`, `gate-metal-bars`, `gate-lasers` (no locked-door
  concept). Only `gate.glb` is kept as a decorative wall.
- **Textures**: 3 colormap variants per kit (`colormap.png`, `variation-a.png`,
  `variation-b.png`), shared UVs. Renderer swaps the `map` texture by
  variant index.
- **Furniture-kit**: 140 props, all sub-cell, kit-agnostic. Single texture.

### 3D — Player model

- Path: `asset/Butter Robot.glb`
- Size ~0.43 × 0.93 × 0.68 m. 48 meshes, **0 animations**.
- Single rigid model: yaw root by camera yaw. Origin is mid-height; runtime
  measures bbox once on load and offsets so the base sits on y=0.

### Asset manifest format

`scripts/build-manifest.mjs` walks a kit folder, extracts each GLB's bbox,
infers cell footprint, writes JSON like:

```jsonc
{
  "kit": "dungeon",
  "cellMeters": 4,
  "textureVariants": [/* 3 colormap paths */],
  "entries": [
    {
      "id": "dungeon:corridor",
      "file": "/.../corridor.glb",
      "kind": "module",
      "footprintCells": [1, 1],
      "sizeMeters": [4.0, 4.15, 4.0],
      "bboxMin": [-2, 0, -2], "bboxMax": [2, 4.15, 2],
      "baseY": 0, "defaultHeight": 0,
      "preview": "/.../Previews/corridor.png"
    }
  ]
}
```

`kind` is one of **three**:
- `module` — cell-occupying. Multiple may stack (floor + floor-detail).
- `wall` — edge-mounted; rotation picks cell edge. Includes
  `template-wall*`, `template-wall-corner`, `template-wall-top`,
  `template-wall-stairs`, `gate.glb`.
- `deco` — sub-cell free placement. Includes all furniture-kit items,
  `template-detail`, `cables` (space).

`defaultHeight` seeds the editor's initial Y: 0 for floor-mounted, 1.5 m for
wall-mounted (`bathroomMirror`, `hoodLarge`, `hoodModern`).

### Tile palette (2D)

`src/core/tileset.ts` exports the tilesheet metadata. Editor palette exposes
**all 1078 tiles** in source layout. No curation — author picks any tile.

## Open Questions

- **2D**: whether to add a `transparent: boolean` flag per cell so some
  non-walkable tiles can also occlude LOS (currently they don't — only outer
  walls block). Decide if the visual feel needs it.

## Reverted / rejected approaches

Kept here so the rationale survives — no implementation detail, just the why.

- **RTT for 3D portals.** Tried in commits `2e1b73a..f91310a`, reverted at
  `849c273`. Buggy nested portals, camera lag from cross-frame cache, worse
  perf than clip planes. Clip planes are simpler and ship-correct. Tag
  `phase11-clipplanes` is the rollback point.
- **Stencil for 3D portals.** Listed as a fallback during Phase 11 planning;
  never tried because clip planes worked. Would be the next thing to try if
  some material refuses to honor `clippingPlanes`.
- **Auto-wall in 3D.** Rejected *for authoring*: some kit modules have integral
  walls and there are corner variants, so a generic auto-wall pass would
  conflict with authored intent. (Exception: at runtime, a BLOCKED doorway —
  one with no partner this maze — IS sealed with a single `template-wall` on
  that cell edge. That's targeted, not a blanket interior auto-wall, and matches
  2D, where blocked doorways render as solid walls.)
- **Multi-floor / stairs in 3D.** Out of scope for the prototype. Stairs
  models excluded from manifest. Revisit if Discord feedback asks.
- **Animation on the player model.** Rejected: Butter Robot is tracked, no
  per-limb animation needed; yawing the root reads fine.
- **Sharing the 2D editor for 3D.** Rejected: placement model (multi-cell
  anchored modules + sub-cell decos) is too different from per-cell tile
  painting to share a canvas. Separate `editor3d.html`.
- **Decoration tiles as a separate concept (2D).** Folded into the per-cell
  tile id; one tile + one walkable flag is sufficient.
- **Tool modes (paint/erase/walkable buttons).** Replaced by context-sensitive
  clicks (left/right/perimeter).
- **`name` field on rooms.** Not needed; `id` is sufficient.

## Out of Scope

Still deferred (the button-run quest + spray-can graduated INTO scope as
Phases 13–16 — see "Quest / Goal Mechanic"):

- Final game-loop / narrative; scoring, leaderboards.
- Enemies, NPCs.
- Sound.
- Mobile / touch input.
- 3D multi-floor / stairs / Z-axis navigation.
