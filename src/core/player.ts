import type { RoomTemplate } from './roomTemplate';
import type { DoorwayDef } from './doorway';

// World units = tile units. The player is a circle that moves freely; collision
// is resolved per-axis so sliding along walls works.

export interface Player {
  x: number;       // tile units, fractional
  y: number;
  radius: number;  // tile units
  speed: number;   // tiles per second
}

export function makePlayer(x: number, y: number): Player {
  return { x, y, radius: 0.3, speed: 4.5 };
}

// True if the integer cell (cx, cy) is solid for the player. Cells outside the
// room interior are also solid in Phase 2 (no doorway crossing yet). Doorway
// cells are *not* punched out here — that's Phase 3.
export function isCellSolid(room: RoomTemplate, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= room.width || cy >= room.height) return true;
  const row = room.walkable[cy];
  if (!row) return true;
  return row[cx] === false;
}

// Resolve circle-vs-AABB along a single axis. `axis` is the axis the player
// just moved along; we only push back on that axis so motion on the other axis
// is unaffected (gives sliding behavior).
function resolveAxis(
  room: RoomTemplate,
  p: Player,
  axis: 'x' | 'y',
): void {
  const minCX = Math.floor(p.x - p.radius);
  const maxCX = Math.floor(p.x + p.radius);
  const minCY = Math.floor(p.y - p.radius);
  const maxCY = Math.floor(p.y + p.radius);

  for (let cy = minCY; cy <= maxCY; cy++) {
    for (let cx = minCX; cx <= maxCX; cx++) {
      if (!isCellSolid(room, cx, cy)) continue;

      // Cell AABB is [cx, cx+1] x [cy, cy+1]. Find closest point on AABB to
      // player center.
      const closestX = Math.max(cx, Math.min(p.x, cx + 1));
      const closestY = Math.max(cy, Math.min(p.y, cy + 1));
      const dx = p.x - closestX;
      const dy = p.y - closestY;
      const distSq = dx * dx + dy * dy;
      if (distSq >= p.radius * p.radius) continue;

      // Penetrating — push out along the moved axis only.
      if (axis === 'x') {
        if (p.x < cx + 0.5) p.x = cx - p.radius - 1e-4;
        else                p.x = cx + 1 + p.radius + 1e-4;
      } else {
        if (p.y < cy + 0.5) p.y = cy - p.radius - 1e-4;
        else                p.y = cy + 1 + p.radius + 1e-4;
      }
    }
  }
}

export function movePlayer(
  room: RoomTemplate,
  p: Player,
  dx: number,
  dy: number,
): void {
  if (dx !== 0) {
    p.x += dx;
    resolveAxis(room, p, 'x');
  }
  if (dy !== 0) {
    p.y += dy;
    resolveAxis(room, p, 'y');
  }
}

// Pick a sensible spawn: the center of the first walkable cell found scanning
// outward from the geometric centre. Falls back to (w/2, h/2) if everything
// is blocked (shouldn't happen for sane rooms).
export function pickSpawn(room: RoomTemplate): { x: number; y: number } {
  const cx0 = Math.floor(room.width / 2);
  const cy0 = Math.floor(room.height / 2);
  const maxR = Math.max(room.width, room.height);
  for (let r = 0; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const cx = cx0 + dx;
        const cy = cy0 + dy;
        if (!isCellSolid(room, cx, cy)) {
          return { x: cx + 0.5, y: cy + 0.5 };
        }
      }
    }
  }
  return { x: room.width / 2, y: room.height / 2 };
}

// Convenience: list every doorway endpoint as a world-coord segment along the
// room edge. Used by the renderer to highlight openings.
export function doorwaySegments(
  room: RoomTemplate,
): { side: DoorwayDef['side']; x0: number; y0: number; x1: number; y1: number }[] {
  return room.doorways.map((d) => {
    const w = d.width;
    switch (d.side) {
      case 'N': return { side: 'N', x0: d.position, y0: 0, x1: d.position + w, y1: 0 };
      case 'S': return { side: 'S', x0: d.position, y0: room.height, x1: d.position + w, y1: room.height };
      case 'W': return { side: 'W', x0: 0, y0: d.position, x1: 0, y1: d.position + w };
      case 'E': return { side: 'E', x0: room.width, y0: d.position, x1: room.width, y1: d.position + w };
    }
  });
}
