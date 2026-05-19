import type { RoomTemplate } from './roomTemplate';
import type { DoorSide, DoorwayDef } from './doorway';
import { oppositeSide } from './doorway';
import type { Maze, RoomInstance, Connection, DoorwayRef } from './mazeGraph';

export interface GenerateOptions {
  pool: RoomTemplate[];
  roomCount: number;
  maxRetries?: number;
  maxTwoOptIters?: number;
  rng?: () => number;
}

export interface GenerateResult {
  maze: Maze;
  attempts: number;
  twoOptSwaps: number;
}

// Each doorway in the maze is identified by an "endpoint" — a (room instance,
// doorway-id-within-template) pair, plus its side for fast bucketing.
interface Endpoint {
  roomId: number;
  doorwayId: string;
  side: DoorSide;
  width: number;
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

// Simple union-find over instance ids (which we know are contiguous starting at 0).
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
    if (this.size[a]! < this.size[b]!) { this.unionInternal(b, a); } else { this.unionInternal(a, b); }
    this.components--;
    return true;
  }
  private unionInternal(big: number, small: number): void {
    this.parent[small] = big;
    this.size[big] = this.size[big]! + this.size[small]!;
  }
}

function buildEndpoints(rooms: RoomInstance[]): Endpoint[] {
  const eps: Endpoint[] = [];
  for (const r of rooms) {
    for (const d of r.template.doorways) {
      eps.push({ roomId: r.id, doorwayId: d.id, side: d.side, width: d.width });
    }
  }
  return eps;
}

function bucketBySide(eps: Endpoint[]): Record<DoorSide, Endpoint[]> {
  const b: Record<DoorSide, Endpoint[]> = { N: [], S: [], E: [], W: [] };
  for (const e of eps) b[e.side].push(e);
  return b;
}

function countComponentsFromConnections(
  rooms: RoomInstance[],
  connections: Connection[],
): { uf: UnionFind; components: number } {
  const uf = new UnionFind(rooms.length);
  // Map roomId -> index. We assigned instance ids 0..n-1, so identity works.
  for (const c of connections) uf.union(c.a.roomId, c.b.roomId);
  return { uf, components: uf.components };
}

function balanceAndMatch(
  eps: Endpoint[],
  rng: () => number,
): { connections: Connection[]; blocked: DoorwayRef[] } {
  const buckets = bucketBySide(eps);
  const blocked: DoorwayRef[] = [];

  // Balance N↔S and E↔W by randomly blocking surplus doorways on the bigger side.
  for (const [a, b] of [['N', 'S'], ['E', 'W']] as [DoorSide, DoorSide][]) {
    while (buckets[a].length > buckets[b].length) {
      const i = pickIndex(rng, buckets[a].length);
      const dropped = buckets[a].splice(i, 1)[0]!;
      blocked.push({ roomId: dropped.roomId, doorwayId: dropped.doorwayId });
    }
    while (buckets[b].length > buckets[a].length) {
      const i = pickIndex(rng, buckets[b].length);
      const dropped = buckets[b].splice(i, 1)[0]!;
      blocked.push({ roomId: dropped.roomId, doorwayId: dropped.doorwayId });
    }
  }

  // Random perfect matching within each pair.
  const connections: Connection[] = [];
  for (const [a, b] of [['N', 'S'], ['E', 'W']] as [DoorSide, DoorSide][]) {
    const aArr = [...buckets[a]];
    const bArr = [...buckets[b]];
    shuffle(aArr, rng);
    shuffle(bArr, rng);
    for (let i = 0; i < aArr.length; i++) {
      const ae = aArr[i]!;
      const be = bArr[i]!;
      connections.push({
        a: { roomId: ae.roomId, doorwayId: ae.doorwayId },
        b: { roomId: be.roomId, doorwayId: be.doorwayId },
      });
    }
  }

  return { connections, blocked };
}

// 2-opt: pick two connections of the same side-pair, swap their partners,
// accept if connectivity strictly improves. Returns # of accepted swaps.
function twoOptImprove(
  rooms: RoomInstance[],
  connections: Connection[],
  endpointsBySide: Record<DoorSide, Endpoint[]>,
  maxIters: number,
  rng: () => number,
): number {
  let accepted = 0;
  // Tag each connection with its side-pair: 'NS' or 'EW'.
  const sideOf = (ref: DoorwayRef): DoorSide => {
    // O(small): walk endpoints on each side and find this ref.
    for (const side of ['N', 'S', 'E', 'W'] as DoorSide[]) {
      if (endpointsBySide[side].some((e) => e.roomId === ref.roomId && e.doorwayId === ref.doorwayId)) {
        return side;
      }
    }
    throw new Error('endpoint not found');
  };
  const tags = connections.map((c) => sideOf(c.a));

  for (let iter = 0; iter < maxIters; iter++) {
    const { components } = countComponentsFromConnections(rooms, connections);
    if (components <= 1) return accepted;

    const i = pickIndex(rng, connections.length);
    let j = pickIndex(rng, connections.length);
    if (j === i) j = (j + 1) % connections.length;
    if (tags[i] !== tags[j]) continue;

    // Swap b ends between (i, j).
    const ci = connections[i]!;
    const cj = connections[j]!;
    const newI: Connection = { a: ci.a, b: cj.b };
    const newJ: Connection = { a: cj.a, b: ci.b };

    const trial = connections.slice();
    trial[i] = newI;
    trial[j] = newJ;
    const after = countComponentsFromConnections(rooms, trial).components;
    if (after < components) {
      connections[i] = newI;
      connections[j] = newJ;
      accepted++;
    }
  }
  return accepted;
}

export function generateMaze(opts: GenerateOptions): GenerateResult {
  const { pool } = opts;
  if (pool.length === 0) throw new Error('Cannot generate a maze with an empty pool.');
  const roomCount = Math.max(1, opts.roomCount);
  const maxRetries = opts.maxRetries ?? 20;
  const maxTwoOptIters = opts.maxTwoOptIters ?? 400;
  const rng = opts.rng ?? Math.random;

  let totalSwaps = 0;
  let lastMaze: Maze | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    // 1) Instantiate rooms. Sample without replacement while the pool has
    // unique templates we haven't used; once exhausted, fall back to random
    // with replacement so larger maze sizes still work.
    const rooms: RoomInstance[] = [];
    const pickOrder = pool.map((_, i) => i);
    shuffle(pickOrder, rng);
    for (let i = 0; i < roomCount; i++) {
      const template = i < pickOrder.length
        ? pool[pickOrder[i]!]!
        : pool[pickIndex(rng, pool.length)]!;
      rooms.push({ id: i, template });
    }

    const eps = buildEndpoints(rooms);
    const epsBySide = bucketBySide(eps);

    // 2-3) Balance & match.
    const { connections, blocked } = balanceAndMatch(eps, rng);

    // 4-5) Connectivity, 2-opt repair.
    let { components } = countComponentsFromConnections(rooms, connections);
    if (components > 1) {
      totalSwaps += twoOptImprove(rooms, connections, epsBySide, maxTwoOptIters, rng);
      components = countComponentsFromConnections(rooms, connections).components;
    }

    const maze: Maze = {
      rooms,
      connections,
      blocked,
      startRoomId: rooms[0]!.id,
    };

    if (components <= 1) {
      return { maze, attempts: attempt, twoOptSwaps: totalSwaps };
    }
    lastMaze = maze;
  }

  // Out of retries — return the best we have. Player just gets a maze with
  // multiple disconnected components; not ideal but useful for debugging.
  return { maze: lastMaze!, attempts: maxRetries, twoOptSwaps: totalSwaps };
}
