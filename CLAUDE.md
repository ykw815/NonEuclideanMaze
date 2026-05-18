# Non-Euclidean Maze Prototype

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
| 2D art             | Top-down pixel-art tileset (Kenney or similar)            |
| 3D art             | Kenney low-poly dungeon assets                            |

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

## Project Structure

```
NonEuclideanMaze/
  CLAUDE.md
  package.json
  vite.config.ts
  tsconfig.json
  index.html               # landing page; links to 2D, 3D, editor
  public/
    assets/                # tilesets, models, sprites
  src/
    core/                  # SHARED logic, renderer-agnostic
      roomTemplate.ts      # template data type + loading
      doorway.ts           # doorway type + helpers
      mazeGraph.ts         # graph data structures
      generator.ts         # maze generation algorithm
      visibility.ts        # which rooms are visible from where (shared rules)
      player.ts            # player state, movement, doorway-crossing logic
    render2d/              # 2D renderer
      main.ts              # entry point
      canvas.ts            # canvas setup, game loop
      drawRoom.ts          # tile rendering for one room
      portalDraw.ts        # recursive portal rendering with clip paths
      lineOfSight.ts       # raycast circle, dark mask overlay
      input.ts             # WASD + mouse
    render3d/              # 3D renderer (Phase 6+)
      main.ts
      ...
    editor/                # in-browser room designer
      main.ts
      palette.ts           # tile picker
      grid.ts              # paint/erase
      doorTool.ts          # mark doorways with side/position
      io.ts                # save/load JSON
  rooms/                   # authored room templates (JSON)
    starter.json
    ...
```

Three top-level entry pages (`/index.html` with links), so we can open the 2D
prototype, the 3D prototype, and the editor independently via Vite's dev server.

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
| 0     | Vite + TS project skeleton, `core/` types, one hand-written room JSON    |
| 1     | In-browser room editor: paint tiles, mark doors, save/load JSON          |
| 2     | 2D renderer for a single room, free WASD movement, wall collision        |
| 3     | Maze generator + multi-room navigation (instant teleport at doorways)    |
| 4     | Portal rendering (clip-path recursion), see into adjacent rooms          |
| 5     | Line-of-sight mask, recursion-depth tuning, playtest                     |
| 6     | **Decision point**: is the mechanic worth building 3D for?               |
| 7     | 3D renderer baseline: three.js, one room, first-person controls          |
| 8     | 3D portal rendering with clipping planes, multi-room navigation          |
| 9     | Second decision point: 2D vs 3D for the larger game                      |

## Asset Plan

- **2D**: Kenney "Tiny Dungeon" or "Roguelike Pack" (top-down pixel art). Floor,
  wall (typed by side), door/passage tiles. CC0 license.
- **3D**: Kenney "Mini Dungeon" or similar low-poly pack. Wall, floor, ceiling,
  doorframe models. CC0.
- All assets go in `public/assets/`. Editor will read tile metadata from a
  manifest JSON we author alongside.

## Open Questions / Decide Later

- Exact 3D portal technique (clipping planes vs stencil vs RTT). Re-evaluate at
  Phase 7.
- Max render recursion depth — tune empirically in Phase 5.
- Player collision shape (circle? small square?) — start with a circle.
- Whether to allow multiple instances of the same template in one maze — yes for
  now (helps balance door counts), can revisit.
- Whether the editor saves to disk via the Vite dev server's filesystem (needs
  a tiny dev-only endpoint) or downloads JSON files for the user to drop into
  `rooms/`. Decide in Phase 1.

## Out of Scope (for prototype)

Mentioned in the original brief but explicitly deferred until after the
mechanic is validated:

- Task system (push buttons in order, exit conditions).
- Tools (spray-can to leave wall/floor marks).
- Timers, scoring, win/lose states.
- Enemies, NPCs.
- Sound.
- Mobile / touch input.
