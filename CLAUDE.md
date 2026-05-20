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

Two renderers are planned for the same underlying logic:

- **2D top-down** with line-of-sight masking, player centered on screen.
- **3D first-person** with portal-aligned room placement.

The point of the prototype is to evaluate how the mechanic *feels* in each form
and decide whether to include it in a larger game, and if so, which view.

## Current Status

| Phase | State        | Notes                                                  |
| ----- | ------------ | ------------------------------------------------------ |
| 0     | ✅ done      | TS + Vite scaffold, multi-page setup, core types       |
| 1a    | ✅ done      | Editor: doorway toggle, dim resize, save/load          |
| 1b    | ✅ done      | Cell tiles (left-click paint), walkability (right-click toggle), full palette |
| 1c    | ✅ done      | 21 rooms authored under `rooms/`                       |
| 2     | ✅ done      | 2D renderer: single room, WASD, circle-vs-AABB collision |
| 3     | ✅ done      | Maze generator + instant-teleport doorway crossing     |
| 4     | ✅ done      | Portal rendering: see into adjacent rooms via clipped recursion |
| 5     | ✅ done      | LOS-pruned recursion, depth 6, stable frustum, 1-px collision |
| 6     | 🟡 in design | 3D pivot: pick asset abstraction, design 3D editor + schema |
| 7+    | ⬜ not started | three.js renderer, 3D generator, portal rendering        |

What exists today:

- `src/core/doorway.ts`, `src/core/roomTemplate.ts`, `src/core/tileset.ts`,
  `src/core/roomLoader.ts`, `src/core/player.ts`, `src/core/mazeGraph.ts`,
  `src/core/generator.ts` — data model + validation + tilesheet metadata +
  API fetch + player state and per-axis collision + maze graph types and
  generator (balanced pairing + 2-opt repair + union-find connectivity).
- `vite-plugins/roomsApi.ts` — dev-only `GET/PUT/DELETE /api/rooms[/:id]`
  writing to `rooms/*.json`.
- `src/editor/` — in-browser editor: room list sidebar, perimeter chrome for
  doorway clicks, interior tile painting via full 1078-tile palette,
  right-click to toggle walkable, dim resize with grid clipping, save/load,
  Ctrl+S. Loads both new format and the prior (decorations + perimeter) format
  via `normalizeRoom`.
- `src/render2d/` + `2d.html` — Canvas2D renderer in **maze mode by default**:
  generates a maze from all authored rooms on load (and on the Regenerate
  button), centres the camera on the player, draws the current room plus
  adjacent rooms recursively through each open doorway (Phase 4). Each portal
  is clipped to a triangular frustum from the player through the doorway
  endpoints, so off-axis rooms only show what the player can geometrically
  see through the opening. Recursion depth defaults to 3. WASD/arrows for
  movement, Shift to sprint. Walking through an open doorway teleports the
  player into the partner room while preserving motion. Blocked doorways
  render with a locked-door sprite (tile #550) over the interior cell so the
  player can tell them apart from open ones. Player sprite is tile #318 from
  the transparent variant of the tilesheet so it doesn't occlude floor
  details. URL flags: `?room=<id>` for single-room debug,
  `?n=<count>` for maze size (default 12).
- `3d.html` is a stub page only.

## Goals

- Validate that the non-Euclidean mechanic is fun / interesting to navigate.
- Compare 2D top-down vs 3D first-person for feel and legibility.
- Build only the smallest set of features needed to make that judgement.

> **Audience update (2026-05):** the prototype is now also a public-facing
> demo we plan to share with the Discord community — both for marketing and
> to gather feedback on the mechanic, 2D-vs-3D preference, room-count vs
> difficulty, and what gameplay element (puzzle, enemy, …) to layer on top.
> Implementation rigor is unchanged, but visual/UX polish is back in scope
> where it's cheap.

Explicitly **not** goals for the prototype:

- Final game-loop, win conditions, narrative.
- Tasks, tools (spray-can marker), exit doors, timers — these come later if the
  mechanic survives the prototype.

## Decisions (locked in)

| Topic              | Choice                                                    |
| ------------------ | --------------------------------------------------------- |
| Build order        | 2D first, then 3D                                         |
| Project structure  | Single repo, shared logic core, two renderers             |
| Language           | TypeScript                                                |
| Build tool         | Vite                                                      |
| 3D library         | three.js (when we get there)                              |
| 2D rendering       | Canvas2D                                                  |
| Movement           | Free movement, WASD + mouse, not grid-based               |
| Room shape         | All rectangular                                           |
| 2D room orientation| Fixed (no rotation); doors are typed N/S/E/W              |
| 3D room orientation| Free rotation (door types not needed)                     |
| Room authoring     | Custom in-browser editor (built as part of the project)   |
| Editor save path   | PUT to dev-only Vite middleware → writes `rooms/<id>.json`|
| Cell model         | Every interior cell stores a tile id + a walkable flag. No separate "floor" vs "decoration" concept |
| Stored W × H       | INTERIOR dims only. Perimeter is editor chrome, not data  |
| Perimeter at runtime | Zero-width: adjacent rooms share the perimeter at their seam. Walls only render once between two rooms |
| Editor clicks      | Left-click interior = paint selected tile · right-click interior = toggle walkable · click perimeter chrome = toggle doorway |
| Eraser             | Clear the selected tile (✕ button); painting with no selection sets the cell to null |
| 2D art             | Kenney 1-bit pack, `colored_packed.png` tilesheet         |
| 3D art             | Kenney modular-dungeon-kit + modular-space-kit + furniture-kit |
| Static asset dir   | `asset/` (Vite `publicDir`), not `public/`                |
| 3D cell size       | **1 cell = 4 m world units** (matches Kenney's grid)      |
| 3D rotation        | Modules + decos rotate in 90° steps only (0/1/2/3)         |
| 3D module footprint| Always N × M whole cells. Anchor cell stores the placement; covered cells are marked occupied |
| 3D walls           | **Author seals rooms manually** with wall modules. No auto-wall — some modules have integral walls and corner variations |
| 3D texture variant | Each kit ships 3 textures (`colormap`, `variation-a`, `variation-b`). Stored per cell as `tex: 0\|1\|2`; renderer swaps the colormap material |
| 3D room kit        | One kit per room, but the maze freely mixes dungeon + space rooms (the biome flip is itself a non-Euclidean cue) |
| 3D deco            | Always sub-cell, freely placed in (x, y, z). Z auto-snaps to the highest surface beneath at placement time; author can nudge if the model's origin isn't at its base |
| 3D vertical        | **Flat maze for the prototype.** No stairs, no multi-floor. Stairs models are excluded from the manifest |
| 3D player model    | `asset/Butter Robot.glb` (~0.93 m tall, 48 meshes, **no animations**). Yaw the root node by camera yaw; no per-limb motion |
| 3D player POV      | First-person. Debug top-down view toggled by **Ctrl+Shift+D** (no URL flag — toggling at runtime preserves whatever bug state was on screen) |

## Glossary

- **Room template**: a pre-designed rectangular room with floor/wall tiles and a
  set of doorways. Stored as data, never modified at runtime.
- **Room instance**: an instance of a template placed in an active maze. Multiple
  instances of the same template may exist in one maze (for example to close a
  loop).
- **Doorway**: an opening at the perimeter of a room. There is no physical
  door object; the term "door" is shorthand for "doorway." Every doorway has a
  wall side (N/S/E/W in 2D) and a position along that wall (in *interior*
  coordinates, 0..width-1 for N/S or 0..height-1 for E/W).
- **Connection**: a fixed 1-to-1 pairing between two doorways, decided at maze
  generation time. Walking through one side of a connection emerges from the
  other side.
- **Maze graph**: nodes are room instances, edges are connections. Always a
  single connected component (generation enforces this).
- **Active visible set**: the rooms currently rendered for the player. Computed
  each frame from the player's position and visibility, bounded by a maximum
  recursion depth.
- **Tile**: a sprite id into the tilesheet, painted on a single interior cell.
  Every cell can hold one tile (or `null` for "no tile"). Visual only — the
  tile id does not imply walkability.
- **Walkable flag**: per-cell boolean. `false` blocks player movement (used to
  carve internal walls / corridors, e.g. a maze-inside-a-room).
- **Editor perimeter chrome**: the 1-cell-thick frame rendered around the
  interior grid in the editor *only*. Not part of the room data. Exists so
  clicking the appropriate edge cell toggles a doorway on that side.
- **Module (3D)**: a GLB mesh from a Kenney modular kit that occupies an
  N × M block of cells. Always rotated in 90° steps. Some modules already
  include integral walls / corner pieces — there is no auto-wall pass in 3D.
- **Footprint (3D)**: a module's `{ w, h }` size in cells. Stored in the
  manifest. The anchor cell holds the placement; the other (w·h − 1) cells
  it covers are marked occupied so nothing can overlap.
- **Texture variant (3D)**: each kit ships 3 colormap textures. A per-cell
  `tex: 0 | 1 | 2` index picks which one applies, swapped via material at
  render time. Variant 0 = `colormap.png`, 1 = `variation-a`, 2 = `variation-b`.
- **Deco (3D)**: a small kit-agnostic prop (furniture-kit) placed inside a
  cell with sub-cell `(x, y)` offset, free Z, and 90° rotation. Z auto-snaps
  to the highest existing surface at placement time.
- **Asset manifest**: a per-kit JSON file listing every usable GLB with its
  kind (`module | wall | doorway | floor-decal | deco`), footprint, base-Y
  offset, default mount (`floor | wall | ceiling`), and bbox in meters.
  Generated by `scripts/build-manifest.ts`, hand-curated, committed.

## Core Mechanic Details

### Doorways and connections

- Each room template declares its doorways: side, position-along-wall, width.
- A connection is between two specific doorway instances. The pairing is fixed
  for the lifetime of the maze.
- Doorways are open passages — the player walks through them seamlessly.
- "Blocked doorway": a doorway in a room template that, in a particular maze, is
  walled off because no valid partner could be paired with it. Visually rendered
  as a wall tile so the player cannot tell it was ever a doorway.

### Why rooms are typed (N/S/E/W) in 2D

The 2D renderer uses a top-down tileset where walls look different depending on
which side of the room they are on (top wall vs. side wall vs. bottom wall). If
we rotated rooms, the wall art would be wrong. So in 2D rooms keep their
authored orientation, and the connection rule is:

- N door ↔ S door
- E door ↔ W door

In 3D, rooms can be rotated freely in world space without breaking the art, so
this constraint does not apply — any door can pair with any door.

### Perimeter has zero width at runtime

In the editor, the perimeter is drawn as a 1-cell-thick frame around the
interior so the user has something concrete to click for doorway placement.
**That frame is not part of the room data.** When two rooms are placed
adjacent through a connected doorway in-game, their interiors butt directly
against each other and share a single 0-width seam. The walls drawn at the
seam are rendered by the renderer (Phase 2) from the perimeter rule —
typically a single column/row of wall sprites between the two interiors,
with the doorway tiles open.

This means: doorway-position coordinates in the data are *interior*
coordinates (0..width-1 for N/S, 0..height-1 for E/W), and a doorway at
position `p` aligns interior cell `(p, 0)` of the north-side room with
interior cell `(p_partner, height-1)` of the south-side room.

### Tiles and walkability

Every interior cell of a room template stores **one tile id** (or `null`) and
**one walkable flag**. There is no separate concept of "floor" vs "wall" vs
"decoration": each is just a tile id chosen by the author, plus a
walkable/blocked flag. This is what makes both "decorated rooms" (image #5)
and "internal corridors / mini-mazes" (image #7) expressible with one model.

Rules:

- Storage uses two parallel 2D arrays, both indexed `[y][x]`:
  - `tiles: (number | null)[][]` — `null` means no tile painted (the cell is
    blank; the renderer is free to fall back to a default floor sprite).
  - `walkable: boolean[][]` — default `true`; `false` blocks the player.
- Schema:
  ```ts
  interface RoomTemplate {
    id: string;
    width: number;          // INTERIOR width (1..MAX_ROOM_DIM)
    height: number;         // INTERIOR height
    tiles: (number | null)[][];
    walkable: boolean[][];
    doorways: DoorwayDef[]; // positions in interior coords
  }
  ```
- A doorway is independent of the tile/walkable state of its perimeter chrome
  cell — the chrome doesn't exist in data. Doorway position uses *interior*
  coordinates: a north doorway at `position: 2` opens the wall above interior
  cell `(2, 0)`.
- No name field. The id is the only identifier.

For 3D later: the same tile-id-per-cell model maps to a mesh-per-tile
catalog (Phase 7+).

### 3D rooms (modules + decos + texture variant)

3D rooms use a different data model from 2D — different enough that they
get their own file (`rooms3d/`) and core module (`src/core3d/`). The 2D
schema is untouched.

Conceptually a 3D room is **floor cells** plus **decorations on top of
them**. Modules occupy `N × M` whole cells (with 90° rotation); decos are
sub-cell props with `(x, y, z)` positioning. There is no per-cell wall flag
— walls are author-placed wall modules or come integral with a chosen floor
module. **No auto-wall.**

```ts
interface RoomTemplate3D {
  id: string;
  width: number;        // interior cells
  height: number;
  kit: 'dungeon' | 'space';            // primary biome — one per room
  cells: (CellPlacement | null)[][];   // [y][x]; anchor-only (see below)
  decos: DecoPlacement[];
  doorways: DoorwayDef[];              // identical shape to 2D
  // The 'side' on a DoorwayDef is template-local only: it labels which
  // perimeter the doorway sits on for editor UX. The maze generator does
  // NOT use it as a pairing constraint in 3D.
}
interface CellPlacement {
  moduleId: string;   // manifest key, e.g. 'dungeon:corridor-corner'
  rotation: 0|1|2|3;  // quarter turns clockwise (top-down)
  tex: 0|1|2;         // texture variant for this cell
}
interface DecoPlacement {
  decoId: string;     // manifest key, e.g. 'furniture:bench'
  cellX: number;      // anchor cell coords (used for "which room owns me")
  cellY: number;
  ox: number;         // sub-cell X offset in meters within the cell (0..4)
  oy: number;         // sub-cell Y offset
  z: number;          // height in meters above the room floor
  rotation: 0|1|2|3;
}
```

Storage notes:

- **Anchor cell only**: when a multi-cell module sits at `(ax, ay)` with
  footprint `(w, h)` and rotation `r`, only `cells[ay][ax]` stores the
  placement. The editor maintains a derived "occupied" mask so other
  modules can't overlap. The mask is rebuilt on load, not stored.
- **Rotation swaps footprint dims**: rotation 1 and 3 turn an `(w, h)`
  footprint into `(h, w)` cells of coverage. Anchor stays at the same cell;
  coverage extends in different directions.
- **Doorway position** uses interior cell coords, same as 2D. Width is in
  cells. The renderer treats the doorway as an opening that spans the wall
  at that cell range.
- **Texture variant per cell** (not per room or per module) so an author
  can mottle a floor for visual variety. The 3 variants come from a
  kit-shared texture set; the same `tex` index in dungeon vs space picks
  the matching slot in each kit.
- **Deco Z auto-snap on placement** (editor only): when the user clicks to
  place a deco at cell `(cx, cy)` with offset `(ox, oy)`, the editor scans
  decos already in that cell that intersect the new deco's xy footprint and
  sets `z` to the highest `(z + bbox.y_size)` it finds, or to the floor
  module's surface height if no deco is hit. The author can then nudge `z`
  manually if a model's origin isn't at its base. Stored Z is whatever the
  author last set — never recomputed at load.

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
  index.html                # landing page; links to editor / 2D / 3D + editor3d
  editor.html               # 2D room editor page
  editor3d.html             # 3D room editor page (Phase 7)
  2d.html                   # 2D renderer page
  3d.html                   # 3D renderer page (Phase 9+)
  asset/                    # Vite publicDir (served at URL root)
    Butter Robot.glb                   # player model (Phase 9+)
    kenney_1-bit-pack/                 # 2D tileset
    kenney_modular-dungeon-kit_1.0/    # 3D modules (dungeon biome)
    kenney_modular-space-kit_1.0/      # 3D modules (space biome)
    kenney_furniture-kit/              # 3D deco items (kit-agnostic)
  src/
    core/                   # SHARED, 2D-flavoured but mostly geometric
      doorway.ts            # types + helpers (coordinate convention here)
      roomTemplate.ts       # RoomTemplate, normalizeRoom, validation, resize
      tileset.ts            # 2D tilesheet metadata
      roomLoader.ts         # fetch + normalize room from /api/rooms
      player.ts             # Player + MazePlayer, collision, doorway crossing
      mazeGraph.ts          # Maze types + partner/open-doorway lookups
      generator.ts          # balanced pairing + 2-opt + union-find connectivity
    core3d/                 # SHARED, 3D-specific
      roomTemplate3d.ts     # RoomTemplate3D, CellPlacement, DecoPlacement
      room3dLoader.ts       # fetch + normalize from /api/rooms3d
      manifests/            # generated by scripts/build-manifest.ts
        dungeon.json
        space.json
        furniture.json
      manifest.ts           # types + load helper for the JSON above
      generator3d.ts        # simplified pairing (no NESW constraint)
    editor/                 # in-browser 2D room designer
      main.ts               # entry; wires DOM, manages state
      editor.css            # styling
    editor3d/               # in-browser 3D room designer (Phase 7)
      main.ts               # entry; top-down view, module + deco placement
      editor3d.css          # styling
    render2d/               # 2D renderer
      main.ts               # canvas, game loop, render + input
      style.css             # page layout
    render3d/               # 3D renderer (Phase 9+)
      main.ts               # three.js scene, FPS controls, portal rendering
      style.css             # page layout
  rooms/                    # 2D room templates (JSON)
    *.json
  rooms3d/                  # 3D room templates (JSON, Phase 7+)
    *.json
```

Multi-page setup: each HTML at root is a separate Vite entry. `src/core/`
and `src/core3d/` are shared library code; the two editors and two renderers
each get their own entry but reuse cores. `roomsApi.ts` handles both
`/api/rooms` (2D) and `/api/rooms3d` (3D) with the same shape.

## Maze Generation Algorithm (2D)

Inputs: pool of room templates, target room count `K`, max retries.

```
1. Pick K templates from the pool. Sample without replacement while we have
   unused templates (so a maze with K ≤ poolSize uses every room exactly
   once); fall back to with-replacement once the pool is exhausted.
   Instantiate.
2. Inventory all doorways by type: countN, countS, countE, countW.
3. Balance: while countN > countS, randomly block one N-doorway. Same for S>N
   and E↔W. After this step countN == countS and countE == countW.
4. Random perfect matching: shuffle N-doorways and S-doorways, pair them in
   order. Same for E↔W. Each pair becomes a connection.
5. Connectivity check via union-find over room instances. If single component,
   done.
6. If disconnected, run 2-opt swaps: pick two existing connections of the same
   type-pair, swap their partners, accept if connected-component count
   decreases. Repeat until connected or hit iteration limit.
7. If still disconnected, restart from step 3 (reshuffle blocks + matching),
   up to `maxRetries` times.
```

Notes:

- Connections are between specific doorway instances (with position-along-wall),
  not generic N-doors. Two N-doors on the same room are independent endpoints.
- Allow multiple instances of the same template — useful for getting door-type
  balance.
- For 3D version later, this algorithm collapses: no type constraint, just
  random perfect matching on all doorways + connectivity check.

## Rendering Strategy

### 2D (Phase 2–5)

- Player is centered on screen. World scrolls under the player.
- World units = tile units. Phase 2 renders at `PIXELS_PER_TILE = 40` (canvas
  draws via a single `ctx.setTransform` that maps world to pixel).
- Phase 2 collision is per-axis (move X, push back on X; move Y, push back
  on Y) so the player slides cleanly along walls. Player is a circle of
  radius 0.3 tiles, base speed 4.5 tiles/s, Shift sprints at 1.8×. Player is
  drawn as a single tile sprite (tile #318) from
  `colored-transparent_packed.png` so the floor underneath stays visible.
  Open doorways carve a 1-cell-deep walkable extension out of the room
  perimeter so the player can cross the threshold; the moment the player
  centre passes the perimeter line within a doorway, the renderer swaps the
  current room to the partner and remaps `(x, y)` onto the partner doorway,
  preserving overshoot so motion stays smooth (Phase 3). Blocked doorways
  stay solid walls and are additionally marked with a locked-door sprite
  (tile #550) on the interior cell so they read differently from regular
  walls.
- Phase 4 portal recursion: starting from the player's current room at world
  origin, the renderer walks each open doorway, computes a translation that
  aligns the partner room's matching doorway, and draws the partner room
  there. The drawing is wrapped in `ctx.save() / ctx.clip(frustum) / …
  / ctx.restore()` where `frustum` is a triangle with apex at the player and
  legs extending through the doorway corners. The legs are built by
  normalising each `corner − player` direction and walking `FRUSTUM_FAR`
  tiles, so the cone is angularly correct regardless of how close the
  player is to a corner. The apex is clamped to sit at least
  `FRUSTUM_APEX_EPS` inside the room from the doorway plane, so the
  triangle stays non-degenerate when the player is right at the threshold.
  We skip the doorway we entered through at each level so a straight
  corridor doesn't recurse back.
- Phase 5 LOS-pruned recursion: each recursion call carries a `chain` of
  the doorway segments (in world coords) it has crossed — one per portal
  back to the player's room. Before recursing through a candidate doorway
  D at depth N, we sample points just inside D in world coords and ask:
  does the straight line from the player to each sample cross **every**
  segment in the chain? If no sample's line crosses every segment, the
  candidate is pruned. The chain has length 0 at depth 0 (player is in
  the room, every open doorway is trivially visible). **Non-walkable
  interior cells DO NOT occlude LOS** (a pillar, a candle or a pit can be
  stood on/around but is visually see-through); only the room's outer
  walls — which are exactly the segments in the chain — block sight. If
  we later need some interior tiles to block sight we'll add a separate
  `transparent: boolean` per cell rather than overloading walkability.
- Rendering is **post-order DFS**: each recursive call draws its children
  first (deeper rooms paint first, with their own frustum clips), then
  finally calls `drawRoomAt` on the current room. This guarantees back-to-
  front ordering: when non-Euclidean placement makes a depth-2 room overlap
  level 0 in world space, level 0 (drawn last) paints over the stray. The
  player's room is always fully visible because nothing is drawn after it
  at depth 0.
- Player collision radius is 0.02 tiles (~1 pixel) so single-tile doorways
  never feel like a squeeze; the on-screen sprite is rendered at ~1 tile
  regardless.
- **Seeing yourself in a loop**: when the maze graph forms a loop and the
  portal recursion lands back on the player's current room (depth > 0),
  the renderer also draws the player sprite at that looped instance's
  translated origin + player local coords. The active frustum clip crops
  it to the visible-through-portals region, so you see your own back
  through the doorway chain.
- **Debug overlay**: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> toggles
  a debug pass that draws (a) bounding boxes of every rendered room
  coloured by recursion depth (with `d<N> #<roomId>` labels), (b) doorway
  LOS sample points (green = visible, red = blocked), (c) translucent
  frustum outlines, (d) a white crosshair at the player's world position.
  Useful when chasing portal-rendering artifacts.
- Each frame (full Phase 2–5 target):
  1. Compute active visible set: starting from the player's current room,
     recursively walk through doorways the player can see, up to `maxDepth`
     rooms (e.g. 6–10). Track the world-space placement of each visited room
     instance relative to the player's room.
  2. Draw the player's room.
  3. For each visible doorway, set a canvas clip path to the doorway opening,
     translate to where the connected room's matching doorway aligns, and draw
     that room. Recurse with smaller clip paths for further doorways.
  4. Draw entities (boxes, etc.) per room, in the same recursion.
  5. Draw the player sprite on top (so it cleanly overlaps when straddling a
     doorway).
  6. Apply line-of-sight: ring of raycasts from player position, build a dark
     polygonal mask, draw it over everything. Walls and doorway frames block
     rays. Through-doorway visibility uses the same recursive room placement.
- Recursion limit guards against infinite halls when loops form.

### 3D (Phase 9+)

Overall shape mirrors 2D: portal recursion with frustum clipping and LOS
chain pruning, just in three.js instead of Canvas2D.

- **World scale**: 1 cell = 4 m. Player capsule radius ~0.4 m, eye height
  ~1.6 m, walk speed ~4 m/s, sprint 1.8×.
- **Scene composition**: each visible room is a fresh `THREE.Group` placed
  in world space at a doorway-aligned offset, the same way 2D computes
  `placeOffset`. Loops produce multiple groups for the same template.
- **Portal clipping**: each remote room's materials get **4 clipping
  planes** built from the doorway opening + camera position — the 3D
  equivalent of 2D's frustum `ctx.clip()`. If clipping planes are awkward
  for some materials, fall back to **stencil**: stencil-write the doorway
  quad, stencil-test draws of the remote room. Decide during Phase 11.
- **LOS chain pruning**: same algorithm as 2D — each recursion carries a
  chain of doorway opening rectangles in world space, and a candidate
  doorway at depth N is only recursed into if a sample of its opening is
  visible through every prior doorway. The chain is 3D rectangles instead
  of 2D segments; the geometry generalizes cleanly.
- **Doorway crossing**: when the player capsule center passes the doorway
  plane within the opening's footprint, swap `currentRoomId` to the
  partner and translate the player to the matched doorway on the partner
  room. Camera quaternion is preserved.
- **Player model**: `Butter Robot.glb` parented to a root node whose Y
  rotation tracks the camera yaw. No animation. In first-person, the model
  is hidden from the main camera but rendered for self-in-loop portal
  views. Visibility is layer-based: model is on layer 1; main camera masks
  layer 1 but portal cameras don't.
- **Self in loops**: when recursion lands back on the player's current
  room (depth > 0), draw the player model at the translated origin so the
  player sees themselves through the chain of portals. Same logic as 2D.
- **Debug view**: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> toggles a
  top-down debug camera (orthographic, looking straight down at the
  player's current room and visible neighbors), plus on-screen overlay
  showing room bboxes by depth, doorway sample visibility, and chain
  segments. URL-flag debug is **not** used — a runtime toggle preserves
  any bug state already on screen.

## Phase Plan

The order is deliberate — each phase produces something runnable so we can
sanity-check the design before adding more. Phases 0–5 are 2D and complete.
Phases 6–12 are the 3D pivot.

| Phase | Output                                                                   |
| ----- | ------------------------------------------------------------------------ |
| 0     | Vite + TS scaffold, multi-page setup, `core/` types (done)               |
| 1a–c  | 2D room editor + 21 authored rooms (done)                                |
| 2     | 2D renderer for a single room, free WASD movement, wall collision (done) |
| 3     | 2D maze generator + multi-room navigation (instant teleport) (done)      |
| 4     | 2D portal rendering through doorways (done)                              |
| 5     | 2D LOS-pruned portal recursion, depth 6 (done)                           |
| 6     | 3D asset manifests: scan GLBs, hand-tag kind + footprint + base-Y         |
| 7     | 3D editor `editor3d.html`: top-down, module + deco placement, rotation, texture variant, doorways. Saves to `rooms3d/*.json`. |
| 8     | Author ~10 3D rooms (mix of dungeon + space kits)                        |
| 9     | three.js renderer baseline: load one 3D room, FPS controls, robot model, debug top-down toggle |
| 10    | 3D maze generator (simplified pairing, no NESW) + doorway teleport       |
| 11    | 3D portal rendering: clipping planes (or stencil fallback) + LOS chain pruning + self-in-loop |
| 12    | Polish pass for Discord demo: lighting, regenerate UX, intro, README     |

## Asset Plan

All assets live under `asset/` (which is Vite's `publicDir`) and are served at
URL root. CC0 license, downloaded from kenney.nl.

### 2D — Kenney 1-bit pack

- Path: `asset/kenney_1-bit-pack/`
- Tilesheets in use: `Tilesheet/colored_packed.png` for room tiles (opaque
  background) and `Tilesheet/colored-transparent_packed.png` for sprites that
  must not occlude the cell below (player sprite, locked-door icon).
- Dimensions: **784 × 352 px**, tiles **16 × 16 px**, **no padding** (packed).
- Layout: **49 columns × 22 rows = 1078 tiles**. Address a tile by
  `(col, row)`; pixel offset is `(col * 16, row * 16)`.
- Note: `Tilesheet.txt` describes the *unpacked* sheet (1px gap). We use the
  packed variant — different math.

### 3D — Kenney modular kits

- Paths: `asset/kenney_modular-dungeon-kit_1.0/`,
  `asset/kenney_modular-space-kit_1.0/`, `asset/kenney_furniture-kit/`.
- Format used: **GLB** (`Models/GLB format/*.glb` for the modular kits,
  `Models/GLTF format/*.glb` for furniture-kit — both are binary GLB).
- **Grid**: every modular-kit module is `N × M` whole 4 m cells. Verified by
  measuring bbox of every GLB. Footprints in use:
  - `1×1`: `corridor*` (non-wide), `template-floor*`, `template-corner`,
    `template-detail`, all `template-wall*` (edge-only, 1 m thick).
  - `2×2`: `corridor-wide*`, `corridor-transition`, `template-floor-big`.
  - `3×3`: `room-corner`, `room-small*`.
  - `5×3`: `room-wide*`.
  - `5×5`: `room-large*`.
  - **Excluded**: `stairs`, `stairs-wide` (vertical, out of scope).
- **Textures**: each modular kit ships 3 colormap variants in
  `Models/GLB format/Textures/colormap.png` (variant 0),
  `Models/Textures/variation-a.png` (variant 1), `…/variation-b.png`
  (variant 2). All three share the same UV layout; renderer swaps by
  changing the material's `map` texture.
- **Furniture-kit**: 140 props, all sub-cell (largest is `tableCross` at
  ~2 m wide). Treated as kit-agnostic decos. Single texture per item.

### 3D — Player model

- Path: `asset/Butter Robot.glb`
- Size: ~0.43 × 0.93 × 0.68 m (W × H × D). 48 meshes, **0 animations**.
- Treat as a single rigid model: yaw the root node by camera yaw; no
  per-limb motion. Origin is roughly mid-height; runtime measures its
  bbox once on load and offsets so the base sits on the floor.

### Asset manifest format

`scripts/build-manifest.ts` walks a kit folder, extracts each GLB's bbox,
infers the cell footprint, and writes a JSON like:

```jsonc
// src/core3d/manifests/dungeon.json
{
  "kit": "dungeon",
  "textureVariants": [
    "/kenney_modular-dungeon-kit_1.0/Models/GLB format/Textures/colormap.png",
    "/kenney_modular-dungeon-kit_1.0/Models/Textures/variation-a.png",
    "/kenney_modular-dungeon-kit_1.0/Models/Textures/variation-b.png"
  ],
  "entries": [
    {
      "id": "dungeon:corridor",
      "file": "/kenney_modular-dungeon-kit_1.0/Models/GLB format/corridor.glb",
      "kind": "module",
      "footprintCells": [1, 1],
      "sizeMeters": [4.0, 4.15, 4.0],
      "baseY": 0,
      "preview": "/kenney_modular-dungeon-kit_1.0/Previews/corridor.png"
    },
    // ...
  ]
}
```

`kind` is one of:
- `module` — placeable floor/corridor/room piece, occupies cells.
- `wall` — edge-only, sits on a cell perimeter.
- `doorway` — special edge piece that *declares* an opening (the `gate*`
  family). Authors place these on cells that have a corresponding doorway
  declared on the room.
- `floor-decal` — flat top-of-floor (`template-floor-detail*`, `cables`).
- `deco` — furniture-kit prop, sub-cell, free Z.

### Tile palette (Phase 1b — 2D)

`src/core/tileset.ts` exports the tilesheet metadata. The editor palette
currently exposes **all 1078 tiles** in their source layout (49 cols × 22
rows). No curation — the author picks any tile, including wall pieces, floor
tiles, props, characters, etc. The author is responsible for making the
result coherent.

## Open Questions / Decide Later

- 3D portal technique: clipping planes vs stencil vs RTT. Quick spike at the
  start of Phase 11 to pick.
- 2D: whether to add a `transparent: boolean` flag per cell so some
  non-walkable tiles can also occlude LOS (currently they don't — only outer
  walls block). Decide after we see whether the visual feel needs it.
- Tile catalog (2D): which subset of the 1078 tiles in `colored_packed.png`
  is worth curating for the editor palette. Start small, grow as needed.
- Whether to expose all 3 texture variants in the editor palette as separate
  picker chips, or as a `tex: 0|1|2` cycle on the currently-selected cell.
  Start with the cycle (less palette clutter); switch if authoring is awkward.

### Resolved

- ~~Editor save mechanism~~ → dev-only Vite middleware PUT, writes to
  `rooms/<id>.json`. See `vite-plugins/roomsApi.ts`.
- ~~Decoration tiles in or out of scope?~~ → **in scope** but no longer a
  separate concept; subsumed into the per-cell tile id (Phase 1b restructure).
- ~~Should rooms store a separate `name` field?~~ → no. The `id` is sufficient
  for the prototype.
- ~~Editor "tool modes" for paint/erase/walkable?~~ → no, replaced by
  context-sensitive clicks (left/right-click on interior, click on perimeter
  for doorway).
- ~~Extend 2D editor with a 3D mode, or build a separate editor?~~ → **separate**
  `editor3d.html` + `src/editor3d/`, sharing roomsApi + ctrl+S handling. The
  placement model (multi-cell anchored modules + sub-cell decos) is too
  different from per-cell tile painting to share a canvas.
- ~~3D vertical / stairs / multi-floor?~~ → **no.** Flat maze only for the
  prototype. `stairs` and `stairs-wide` modules are excluded from the manifest.
- ~~3D auto-wall on cell edges?~~ → no. Authors place wall modules manually
  because some kit modules include integral walls and there are corner
  variations to choose from.
- ~~3D animation on the player model?~~ → no. Butter Robot is a tracked robot;
  yaw the root node, no per-limb animation. Sound is also out of scope.

## Out of Scope (for prototype)

Mentioned in the original brief but explicitly deferred until after the
mechanic is validated:

- Task system (push buttons in order, exit conditions).
- Tools (spray-can to leave wall/floor marks).
- Timers, scoring, win/lose states.
- Enemies, NPCs.
- Sound.
- Mobile / touch input.
- 3D multi-floor / stairs / Z-axis navigation (stairs models excluded from
  the manifest; revisit if Discord feedback suggests it).
