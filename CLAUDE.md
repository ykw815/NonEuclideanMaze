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
| 1     | 🟡 in progress | Room editor: doorways done; decoration tiles next     |
| 2+    | ⬜ not started |                                                       |

What exists today:

- `src/core/doorway.ts`, `src/core/roomTemplate.ts` — data model + validation.
- `vite-plugins/roomsApi.ts` — dev-only `GET/PUT/DELETE /api/rooms[/:id]`
  writing to `rooms/*.json`.
- `src/editor/` — in-browser editor: room list sidebar, grid view, click to
  toggle doorways, dim resize with doorway clipping, save/load, Ctrl+S.
- `2d.html`, `3d.html` are stub pages only.

## Goals

- Validate that the non-Euclidean mechanic is fun / interesting to navigate.
- Compare 2D top-down vs 3D first-person for feel and legibility.
- Build only the smallest set of features needed to make that judgement.

Explicitly **not** goals for the prototype:

- Polished art, audio, or UX.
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
| Decoration tiles   | In scope. Click-to-stamp sprites from a tile palette      |
| 2D art             | Kenney 1-bit pack, `colored_packed.png` tilesheet         |
| 3D art             | Kenney modular-dungeon-kit + modular-space-kit            |
| Static asset dir   | `asset/` (Vite `publicDir`), not `public/`                |

## Glossary

- **Room template**: a pre-designed rectangular room with floor/wall tiles and a
  set of doorways. Stored as data, never modified at runtime.
- **Room instance**: an instance of a template placed in an active maze. Multiple
  instances of the same template may exist in one maze (for example to close a
  loop).
- **Doorway**: an opening in a room's wall. There is no physical door object;
  the term "door" is shorthand for "doorway." Every doorway has a wall side
  (N/S/E/W in 2D) and a position along that wall.
- **Connection**: a fixed 1-to-1 pairing between two doorways, decided at maze
  generation time. Walking through one side of a connection emerges from the
  other side.
- **Maze graph**: nodes are room instances, edges are connections. Always a
  single connected component (generation enforces this).
- **Active visible set**: the rooms currently rendered for the player. Computed
  each frame from the player's position and visibility, bounded by a maximum
  recursion depth.
- **Decoration tile**: a sprite stamped onto an interior floor cell of a room
  template (chest, statue, plant, etc.). Purely visual; helps the player
  recognise a room and form a mental map. Does not block movement.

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

### Room decorations

Empty rectangular rooms all look the same. Decorations exist so the player can
recognise rooms ("the one with the chest in the middle") and build a mental
map of the topology, which is the whole point of the prototype.

Rules:

- A decoration is placed on a single interior floor cell of a room template.
  No perimeter (walls/doorways) and no corners.
- A cell holds at most one decoration. Placing on an occupied cell replaces.
- Decorations are purely visual at prototype stage — no collision, no
  interaction.
- The tile index references `colored_packed.png` (see Asset Plan).
- Schema:
  ```ts
  interface DecorationDef {
    x: number;       // tile coord, 0 <= x < width
    y: number;       // tile coord, 0 <= y < height
    tileId: number;  // index into the tileset (row * 49 + col)
  }
  ```
- Stored on `RoomTemplate.decorations: DecorationDef[]`.

The editor exposes a *curated* palette of decoration tiles (not all 1078) from
`src/core/tileset.ts`. Add to that catalog as new decorations are needed.

For 3D later: decorations become small props (mesh instances) placed on the
floor at the equivalent local coordinates. Mapping tile-index → 3D model is a
Phase 7+ concern.

## Project Structure

```
NonEuclideanMaze/
  CLAUDE.md
  package.json
  tsconfig.json
  vite.config.ts            # multi-page build; publicDir: 'asset'
  vite-plugins/
    roomsApi.ts             # dev-only API → rooms/*.json
  index.html                # landing page; links to editor / 2D / 3D
  editor.html               # room editor page
  2d.html                   # 2D renderer page (stub today)
  3d.html                   # 3D renderer page (stub today)
  asset/                    # Vite publicDir (served at URL root)
    kenney_1-bit-pack/                 # 2D tileset (in use)
    kenney_modular-dungeon-kit_1.0/    # 3D (deferred until Phase 7)
    kenney_modular-space-kit_1.0/      # 3D (deferred until Phase 7)
  src/
    core/                   # SHARED, renderer-agnostic
      doorway.ts            # types + helpers (coordinate convention here)
      roomTemplate.ts       # RoomTemplate, validation
      decoration.ts         # decoration tile def (Phase 1b)
      tileset.ts            # tilesheet metadata + selectable tile catalog
      mazeGraph.ts          # graph (Phase 3)
      generator.ts          # maze gen algorithm (Phase 3)
      visibility.ts         # visible-set traversal (Phase 4)
      player.ts             # state, movement, doorway crossing (Phase 2+)
    editor/                 # in-browser room designer
      main.ts               # entry; wires DOM, manages state
      editor.css            # styling
    render2d/               # 2D renderer (Phase 2+)
      main.ts               # entry (stub today)
    render3d/               # 3D renderer (Phase 7+)
      main.ts               # entry (stub today)
  rooms/                    # authored room templates (JSON)
    *.json
```

Multi-page setup: each HTML at root is a separate Vite entry, sharing
`src/core/` modules. Open the editor, 2D, and 3D pages independently.

## Maze Generation Algorithm (2D)

Inputs: pool of room templates, target room count `K`, max retries.

```
1. Pick K templates from the pool (with replacement allowed). Instantiate.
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
- Each frame:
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

### 3D (Phase 6+, details deferred)

- Place rooms in world space at door-aligned positions. Clone rooms when loops
  close (the same room instance is rendered twice at different world positions
  for a given frame).
- Geometry overlap *will* happen with loops; we cannot embed non-Euclidean in
  flat 3D. Handle overlap with **clipping planes** per remote room: each remote
  room's materials get 4 clipping planes matching the doorway frustum from the
  camera POV. Stencil buffer is a fallback if clipping planes prove awkward.
- Walking through a doorway: when the player crosses the doorway plane, swap
  the "current room" to the connected room and translate the player to the
  other side of the matched doorway. Camera transition is seamless because
  both rooms were already aligned in world space during render.
- Decide between clipping planes vs stencil vs RTT once we get there.

## Phase Plan

The order is deliberate — each phase produces something runnable so we can
sanity-check the design before adding more.

| Phase | Output                                                                   |
| ----- | ------------------------------------------------------------------------ |
| 0     | Vite + TS scaffold, multi-page setup, `core/` types                      |
| 1a    | Room editor: doorway toggle, dim resize, save/load, validation           |
| 1b    | Decoration palette + stamping in editor; tile catalog                    |
| 1c    | Author ~20 room templates                                                |
| 2     | 2D renderer for a single room, free WASD movement, wall collision        |
| 3     | Maze generator + multi-room navigation (instant teleport at doorways)    |
| 4     | Portal rendering (clip-path recursion), see into adjacent rooms          |
| 5     | Line-of-sight mask, recursion-depth tuning, playtest                     |
| 6     | **Decision point**: is the mechanic worth building 3D for?               |
| 7     | 3D renderer baseline: three.js, one room, first-person controls          |
| 8     | 3D portal rendering with clipping planes, multi-room navigation          |
| 9     | Second decision point: 2D vs 3D for the larger game                      |

## Asset Plan

All assets live under `asset/` (which is Vite's `publicDir`) and are served at
URL root. CC0 license, downloaded from kenney.nl.

### 2D — Kenney 1-bit pack

- Path: `asset/kenney_1-bit-pack/`
- Tilesheet in use: `Tilesheet/colored_packed.png`
- Dimensions: **784 × 352 px**, tiles **16 × 16 px**, **no padding** (packed).
- Layout: **49 columns × 22 rows = 1078 tiles**. Address a tile by
  `(col, row)`; pixel offset is `(col * 16, row * 16)`.
- Note: `Tilesheet.txt` describes the *unpacked* sheet (1px gap). We use the
  packed variant — different math.
- Other variants (`monochrome*`, `colored*` unpacked, `*-transparent_*`) are
  ignored unless we have a specific reason to switch.

### 3D — Kenney modular kits (deferred until Phase 7)

- Path: `asset/kenney_modular-dungeon-kit_1.0/` (primary, dungeon flavour)
- Path: `asset/kenney_modular-space-kit_1.0/` (alternate, sci-fi flavour)
- Specific model selection happens at Phase 7.

### Tile catalog (Phase 1b)

`src/core/tileset.ts` exports a small *hand-picked* catalog of tile indices
(into `colored_packed.png`) usable as decorations — chests, statues, plants,
furniture, etc. We do not expose all 1078 tiles in the editor palette; we curate
the ones that make sense as in-room landmarks. Add to the catalog as needed.

## Open Questions / Decide Later

- Exact 3D portal technique (clipping planes vs stencil vs RTT). Re-evaluate at
  Phase 7.
- Max render recursion depth — tune empirically in Phase 5.
- Player collision shape (circle? small square?) — start with a circle.
- Whether to allow multiple instances of the same template in one maze — yes for
  now (helps balance door counts), can revisit.
- Tile catalog: which subset of the 1078 tiles in `colored_packed.png` is worth
  curating for the editor palette. Start small, grow as needed.

### Resolved

- ~~Editor save mechanism~~ → dev-only Vite middleware PUT, writes to
  `rooms/<id>.json`. See `vite-plugins/roomsApi.ts`.
- ~~Decoration tiles in or out of scope?~~ → **in scope**, needed so the player
  can recognise rooms.

## Out of Scope (for prototype)

Mentioned in the original brief but explicitly deferred until after the
mechanic is validated:

- Task system (push buttons in order, exit conditions).
- Tools (spray-can to leave wall/floor marks).
- Timers, scoring, win/lose states.
- Enemies, NPCs.
- Sound.
- Mobile / touch input.
