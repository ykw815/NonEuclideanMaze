import type { RoomTemplate } from './roomTemplate';
import type { DoorSide, DoorwayDef } from './doorway';
import { oppositeSide } from './doorway';
import type { Maze, RoomInstance, Connection, DoorwayRef } from './mazeGraph';

// Quest (Phase 14): force a set of special rooms into every generated maze.
// `switchCount` switch rooms (each a random pick from `switchTemplates`, tagged
// with color index 0..switchCount-1) plus exactly one exit room. These are NOT
// drawn from the normal `pool`.
export interface SpecialRooms {
  switchTemplates: RoomTemplate[];
  switchCount: number;
  exitTemplate: RoomTemplate;
}

export interface GenerateOptions {
  pool: RoomTemplate[];
  roomCount: number;        // total instances, including special rooms
  special?: SpecialRooms;
  // Draw normal rooms WITH replacement from the start (allow repeats even before
  // the pool is exhausted). Default false = without replacement until exhausted,
  // then with replacement.
  forceRedraw?: boolean;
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
  const { pool, special, forceRedraw } = opts;
  if (pool.length === 0) throw new Error('Cannot generate a maze with an empty pool.');
  const roomCount = Math.max(1, opts.roomCount);
  const maxRetries = opts.maxRetries ?? 20;
  const maxTwoOptIters = opts.maxTwoOptIters ?? 400;
  const rng = opts.rng ?? Math.random;

  // Normal (filler) rooms = total minus the forced special rooms.
  const specialCount = special ? special.switchCount + 1 : 0;
  const normalCount = Math.max(0, roomCount - specialCount);

  let totalSwaps = 0;
  let lastMaze: Maze | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    // 1) Instantiate rooms. Normal rooms come first (so the spawn room,
    // rooms[0], is never a switch/exit), then the forced switch rooms, then the
    // single exit room. Ids are the push index so union-find stays contiguous.
    //
    // Normal sampling: without replacement while the pool has unused templates,
    // then with replacement — unless `forceRedraw`, which samples with
    // replacement from the start so repeats can appear before exhaustion.
    const rooms: RoomInstance[] = [];
    const pickOrder = pool.map((_, i) => i);
    shuffle(pickOrder, rng);
    let nextId = 0;
    for (let i = 0; i < normalCount; i++) {
      const template = (!forceRedraw && i < pickOrder.length)
        ? pool[pickOrder[i]!]!
        : pool[pickIndex(rng, pool.length)]!;
      rooms.push({ id: nextId++, template });
    }
    if (special) {
      for (let i = 0; i < special.switchCount; i++) {
        const tmpl = special.switchTemplates[pickIndex(rng, special.switchTemplates.length)]!;
        rooms.push({ id: nextId++, template: tmpl, role: 'switch', switchColor: i });
      }
      rooms.push({ id: nextId++, template: special.exitTemplate, role: 'exit' });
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
