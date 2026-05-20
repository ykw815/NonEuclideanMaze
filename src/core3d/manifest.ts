// Types + loader for the 3D asset manifests under src/core3d/manifests/.
// JSON shape is produced by scripts/build-manifest.mjs.

export type KitId = 'dungeon' | 'space' | 'furniture';

export type EntryKind =
  | 'module'   // cell-occupying floor/corridor/room piece (N × M cells, stackable)
  | 'wall'     // edge-mounted; lives in a cell, rotation picks the edge
  | 'deco';    // sub-cell prop, free (ox, oy, height, rotation) placement

export type DecoMount = 'floor' | 'wall' | 'ceiling';

export interface ManifestEntry {
  id: string;                          // "<kit>:<name>", globally unique
  name: string;                        // bare filename (no extension)
  file: string;                        // URL path under publicDir
  kind: EntryKind;
  occupiesCells: boolean;
  footprintCells: [number, number] | null;  // [w, h] for modules; null otherwise
  sizeMeters: [number, number, number];     // bbox size (X, Y, Z)
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  baseY: number;                       // add to Y to place the model's base on Y=0
  defaultHeight: number;               // initial world-Y when first placed (decos)
  preview: string | null;              // URL to a preview PNG, or null
  mount?: DecoMount;                   // furniture-only
}

export interface KitManifest {
  kit: KitId;
  cellMeters: number;
  textureVariants: string[] | null;    // null for furniture
  entries: ManifestEntry[];
}

import dungeon from './manifests/dungeon.json';
import space from './manifests/space.json';
import furniture from './manifests/furniture.json';

export const MANIFESTS: Readonly<Record<KitId, KitManifest>> = {
  dungeon: dungeon as KitManifest,
  space: space as KitManifest,
  furniture: furniture as KitManifest,
};

const ENTRY_INDEX = new Map<string, ManifestEntry>();
for (const m of Object.values(MANIFESTS)) {
  for (const e of m.entries) ENTRY_INDEX.set(e.id, e);
}

export function getEntry(id: string): ManifestEntry | undefined {
  return ENTRY_INDEX.get(id);
}

export function entriesByKind(kit: KitId, kind: EntryKind): ManifestEntry[] {
  return MANIFESTS[kit].entries.filter((e) => e.kind === kind);
}

export const CELL_METERS = MANIFESTS.dungeon.cellMeters;
