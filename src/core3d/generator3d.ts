// 3D maze generator. The 2D version balances doorway counts per side
// (N↔S, E↔W) and matches within each pair, because the 2D tileset is
// orientation-sensitive. In 3D the room is rendered in free 3D space and
// the doorway's "side" field is just a position label for the editor —
// any doorway can connect to any other doorway. That collapses the
// algorithm down to:
//
//   1) Instantiate K room templates (without replacement while possible).
//   2) Inventory every doorway across instances.
//   3) If the total doorway count is odd, randomly block one to make it
//      even; otherwise the matching can't be perfect.
//   4) Random perfect matching: shuffle the endpoints, pair them in order.
//   5) Connectivity check via union-find over room instances.
//   6) If disconnected, run 2-opt swaps (swap two random connections'
//      partners; accept if components decrease) until connected or hit
//      iteration cap.
//   7) On failure, restart from step 3 with a new matching, up to
//      `maxRetries` attempts.
//
// Returns the best maze even if all retries fail (caller can decide
// whether to render anyway or surface an error).

import type { RoomTemplate3D } from './roomTemplate3d';
import type { Maze3D, RoomInstance3D, Connection3D, DoorwayRef3D } from './mazeGraph3d';

export interface GenerateOptions3D {
  pool: RoomTemplate3D[];
  roomCount: number;
  // Draw rooms WITH replacement from the start (allow repeats even before the
  // pool is exhausted). Default false = without replacement until exhausted.
  forceRedraw?: boolean;
  maxRetries?: number;
  maxTwoOptIters?: number;
  rng?: () => number;
}

export interface GenerateResult3D {
  maze: Maze3D;
  attempts: number;
  twoOptSwaps: number;
  connected: boolean;
}

interface Endpoint {
  roomId: number;
  doorwayId: string;
}

function shuffle<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
}

function pickIndex(rng: () => number, n: number): number {
  return Math.floor(rng() * n);
}

// Union-find over instance ids (contiguous 0..n-1).
class UnionFind {
  private parent: number[];
  private size: number[];
  public components: number;
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.size = new Array(n).fill(1);
    this.components = n;
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]!]!;
      x = this.parent[x]!;
    }
    return x;
  }
  union(x: number, y: number): boolean {
    const a = this.find(x);
    const b = this.find(y);
    if (a === b) return false;
    if (this.size[a]! < this.size[b]!) {
      this.parent[a] = b; this.size[b] = this.size[b]! + this.size[a]!;
    } else {
      this.parent[b] = a; this.size[a] = this.size[a]! + this.size[b]!;
    }
    this.components--;
    return true;
  }
}

function buildEndpoints(rooms: RoomInstance3D[]): Endpoint[] {
  const eps: Endpoint[] = [];
  for (const r of rooms) {
    for (const d of r.template.doorways) {
      eps.push({ roomId: r.id, doorwayId: d.id });
    }
  }
  return eps;
}

function countComponents(rooms: RoomInstance3D[], connections: Connection3D[]): number {
  const uf = new UnionFind(rooms.length);
  for (const c of connections) uf.union(c.a.roomId, c.b.roomId);
  return uf.components;
}

function matchAndBlock(
  eps: Endpoint[],
  rng: () => number,
): { connections: Connection3D[]; blocked: DoorwayRef3D[] } {
  const blocked: DoorwayRef3D[] = [];
  const pool = [...eps];
  shuffle(pool, rng);

  // If odd, drop one at random. We can't pair an odd-count graph.
  if (pool.length % 2 === 1) {
    const dropped = pool.pop()!;
    blocked.push({ roomId: dropped.roomId, doorwayId: dropped.doorwayId });
  }

  const connections: Connection3D[] = [];
  for (let i = 0; i < pool.length; i += 2) {
    const a = pool[i]!;
    const b = pool[i + 1]!;
    connections.push({
      a: { roomId: a.roomId, doorwayId: a.doorwayId },
      b: { roomId: b.roomId, doorwayId: b.doorwayId },
    });
  }
  return { connections, blocked };
}

function twoOptImprove(
  rooms: RoomInstance3D[],
  connections: Connection3D[],
  maxIters: number,
  rng: () => number,
): number {
  let accepted = 0;
  for (let iter = 0; iter < maxIters; iter++) {
    const components = countComponents(rooms, connections);
    if (components <= 1) return accepted;
    if (connections.length < 2) return accepted;

    const i = pickIndex(rng, connections.length);
    let j = pickIndex(rng, connections.length);
    if (j === i) j = (j + 1) % connections.length;

    const ci = connections[i]!;
    const cj = connections[j]!;
    // Swap the `b` ends.
    const newI: Connection3D = { a: ci.a, b: cj.b };
    const newJ: Connection3D = { a: cj.a, b: ci.b };

    const trial = connections.slice();
    trial[i] = newI;
    trial[j] = newJ;
    const after = countComponents(rooms, trial);
    if (after < components) {
      connections[i] = newI;
      connections[j] = newJ;
      accepted++;
    }
  }
  return accepted;
}

export function generateMaze3D(opts: GenerateOptions3D): GenerateResult3D {
  const { pool, forceRedraw } = opts;
  if (pool.length === 0) throw new Error('Cannot generate a 3D maze with an empty pool.');
  const roomCount = Math.max(1, opts.roomCount);
  const maxRetries = opts.maxRetries ?? 25;
  const maxTwoOptIters = opts.maxTwoOptIters ?? 600;
  const rng = opts.rng ?? Math.random;

  let totalSwaps = 0;
  let lastMaze: Maze3D | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    // Sample without replacement while the pool has unused templates;
    // fall back to with-replacement once exhausted so larger maze sizes
    // still work.
    const rooms: RoomInstance3D[] = [];
    const pickOrder = pool.map((_, i) => i);
    shuffle(pickOrder, rng);
    for (let i = 0; i < roomCount; i++) {
      const template = (!forceRedraw && i < pickOrder.length)
        ? pool[pickOrder[i]!]!
        : pool[pickIndex(rng, pool.length)]!;
      rooms.push({ id: i, template });
    }

    const eps = buildEndpoints(rooms);
    if (eps.length < 2) {
      // Single-doorway maze can't connect anything; bail with an isolated
      // graph and let the caller decide.
      return {
        maze: { rooms, connections: [], blocked: [], startRoomId: rooms[0]!.id },
        attempts: attempt,
        twoOptSwaps: totalSwaps,
        connected: rooms.length === 1,
      };
    }

    const { connections, blocked } = matchAndBlock(eps, rng);
    let components = countComponents(rooms, connections);
    if (components > 1) {
      totalSwaps += twoOptImprove(rooms, connections, maxTwoOptIters, rng);
      components = countComponents(rooms, connections);
    }

    const maze: Maze3D = {
      rooms,
      connections,
      blocked,
      startRoomId: rooms[0]!.id,
    };

    if (components <= 1) {
      return { maze, attempts: attempt, twoOptSwaps: totalSwaps, connected: true };
    }
    lastMaze = maze;
  }

  return {
    maze: lastMaze!,
    attempts: maxRetries,
    twoOptSwaps: totalSwaps,
    connected: false,
  };
}

// Quest tagging (Phase 15): mark `switchCount` random non-start rooms as
// switches (colors 0..N-1) and one more as the exit. 3D has no special room
// templates — any pool room can hold a procedural marker — so this is pure
// post-generation tagging. Mutates the maze's RoomInstance3D entries in place.
export function assignQuestRoles(
  maze: Maze3D,
  switchCount: number,
  rng: () => number = Math.random,
): void {
  for (const r of maze.rooms) { delete r.role; delete r.switchColor; }
  const candidates = maze.rooms.filter((r) => r.id !== maze.startRoomId);
  shuffle(candidates, rng);
  // Leave at least one candidate for the exit.
  const n = Math.min(Math.max(0, switchCount), Math.max(0, candidates.length - 1));
  for (let i = 0; i < n; i++) {
    candidates[i]!.role = 'switch';
    candidates[i]!.switchColor = i;
  }
  const exit = candidates[n];
  if (exit) exit.role = 'exit';
}

// Tiny seedable PRNG (mulberry32). Cheap, decent quality for our use case,
// and lets the user reproduce a maze layout by passing ?seed=<n> to the
// renderer.
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
