#!/usr/bin/env node
// Build kit manifests by scanning Kenney GLB folders, extracting bounding
// boxes from each model's POSITION accessors, and writing one JSON per kit
// under src/core3d/manifests/. The output shape is consumed by the editor3d
// and renderer3d code (src/core3d/manifest.ts has the matching TS types).
//
// Run with: node scripts/build-manifest.mjs
//
// Re-run any time we change the kit folder layout, the kind-tagging rules,
// or want to refresh stored bboxes. Committed JSON is the source of truth
// at runtime; this script is the *generator*.

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(__dirname, '..');
const ASSET = join(REPO, 'asset');
const OUT = join(REPO, 'src/core3d/manifests');

const CELL_METERS = 4;
const FOOTPRINT_TOL = 0.4; // allow ±0.4 m wiggle when mapping bbox → cell count

// -----------------------------------------------------------------------------
// GLB bounding box extraction
// -----------------------------------------------------------------------------

function readGlbJson(path) {
  const buf = readFileSync(path);
  const magic = buf.readUInt32LE(0);
  if (magic !== 0x46546c67) throw new Error(`Not a GLB: ${path}`);
  // const version = buf.readUInt32LE(4);
  // const total = buf.readUInt32LE(8);
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== 0x4e4f534a) throw new Error(`First chunk is not JSON: ${path}`);
  return JSON.parse(buf.slice(20, 20 + chunkLen).toString('utf8'));
}

function glbBBox(path) {
  const data = readGlbJson(path);
  const accessors = data.accessors ?? [];
  const posIds = new Set();
  for (const mesh of data.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.attributes?.POSITION != null) posIds.add(prim.attributes.POSITION);
    }
  }
  if (posIds.size === 0) return null;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (const id of posIds) {
    const a = accessors[id];
    if (!a?.min || !a?.max || a.min.length !== 3) continue;
    for (let i = 0; i < 3; i++) {
      if (a.min[i] < mn[i]) mn[i] = a.min[i];
      if (a.max[i] > mx[i]) mx[i] = a.max[i];
    }
  }
  if (!Number.isFinite(mn[0])) return null;
  return {
    min: mn.map((v) => +v.toFixed(4)),
    max: mx.map((v) => +v.toFixed(4)),
    size: [+(mx[0] - mn[0]).toFixed(4), +(mx[1] - mn[1]).toFixed(4), +(mx[2] - mn[2]).toFixed(4)],
  };
}

// -----------------------------------------------------------------------------
// Footprint inference
// -----------------------------------------------------------------------------

function roundCells(meters) {
  // Round bbox size to the nearest integer cell count, demanding that the
  // measurement be within FOOTPRINT_TOL of that integer. Returns null if it
  // doesn't snap cleanly — meaning this isn't a cell-aligned module.
  const cells = Math.round(meters / CELL_METERS);
  if (cells < 1) return null;
  if (Math.abs(meters - cells * CELL_METERS) > FOOTPRINT_TOL) return null;
  return cells;
}

function inferFootprint(size) {
  const w = roundCells(size[0]);
  const h = roundCells(size[2]);
  if (w == null || h == null) return null;
  return [w, h];
}

// -----------------------------------------------------------------------------
// Kind classification rules (per kit)
// -----------------------------------------------------------------------------

// Modular kits (dungeon / space). Names ending with -variation share a base.
function classifyModular(name) {
  // stairs / vertical: excluded from prototype
  if (name.startsWith('stairs')) return null;

  // gate-* are doorways. They sit on a cell edge and are auto-placed by the
  // renderer at declared doorways; they don't appear in the author palette.
  if (name.startsWith('gate')) return { kind: 'doorway', occupiesCells: false };

  // template-wall-corner: corner wall piece (sits at the intersection of two
  // cell edges)
  if (name.startsWith('template-wall-corner')) return { kind: 'wall-corner', occupiesCells: false };
  // template-wall-top / -stairs: trim pieces; flag as wall-trim, edge-mounted
  if (name === 'template-wall-top' || name === 'template-wall-stairs')
    return { kind: 'wall-trim', occupiesCells: false };
  // Other template-wall*: standard edge walls
  if (name.startsWith('template-wall')) return { kind: 'wall', occupiesCells: false };

  // floor decals (on top of an existing floor cell, do not block placement)
  if (name.startsWith('template-floor-detail')) return { kind: 'floor-decal', occupiesCells: false };
  // space-kit cables behave like a floor decal
  if (name === 'cables') return { kind: 'floor-decal', occupiesCells: false };

  // template-detail: standalone small prop in middle of a cell — treat as deco
  if (name === 'template-detail') return { kind: 'deco', occupiesCells: false };

  // template-floor-layer* and -raised: small platform pieces. Treat as
  // floor-decal — they sit on top of a floor cell to vary elevation.
  if (name.startsWith('template-floor-layer')) return { kind: 'floor-decal', occupiesCells: false };

  // Everything else (corridor*, template-floor*, template-corner, room*) is a
  // cell-occupying module.
  return { kind: 'module', occupiesCells: true };
}

// Furniture kit: every item is a sub-cell deco. A few items are wall-mounted
// (mirror, hood) — flag those so the editor places them at a wall and gives
// them wall-relative orientation.
function classifyFurniture(name) {
  const wallMountedPatterns = [
    'bathroomMirror', 'hoodLarge', 'hoodModern',
  ];
  for (const p of wallMountedPatterns) {
    if (name.startsWith(p)) return { kind: 'deco', mount: 'wall', occupiesCells: false };
  }
  // Rugs and lower-half items are floor decos — same kind, default mount.
  return { kind: 'deco', mount: 'floor', occupiesCells: false };
}

// -----------------------------------------------------------------------------
// Manifest builders
// -----------------------------------------------------------------------------

function buildModularKit(kitFolder, kitId) {
  const modelsDir = join(ASSET, kitFolder, 'Models', 'GLB format');
  const previewsDir = join(ASSET, kitFolder, 'Previews');
  const files = readdirSync(modelsDir).filter((f) => f.endsWith('.glb'));

  const entries = [];
  const skipped = [];

  for (const file of files.sort()) {
    const name = basename(file, '.glb');
    const cls = classifyModular(name);
    if (!cls) {
      skipped.push({ name, reason: 'classified excluded' });
      continue;
    }
    const fullPath = join(modelsDir, file);
    const bb = glbBBox(fullPath);
    if (!bb) {
      skipped.push({ name, reason: 'no POSITION accessor with min/max' });
      continue;
    }
    const footprint = cls.occupiesCells ? inferFootprint(bb.size) : null;
    if (cls.occupiesCells && footprint == null) {
      skipped.push({ name, reason: `module bbox ${bb.size} did not snap to ${CELL_METERS} m grid` });
      continue;
    }

    const preview = '/' + relative(ASSET, join(previewsDir, name + '.png')).replaceAll('\\', '/');
    const previewExists = existsSync(join(previewsDir, name + '.png'));

    entries.push({
      id: `${kitId}:${name}`,
      name,
      file: '/' + relative(ASSET, fullPath).replaceAll('\\', '/'),
      kind: cls.kind,
      occupiesCells: cls.occupiesCells,
      footprintCells: footprint,
      sizeMeters: bb.size,
      bboxMin: bb.min,
      bboxMax: bb.max,
      baseY: +(-bb.min[1]).toFixed(4),
      preview: previewExists ? preview : null,
    });
  }

  return { entries, skipped };
}

function buildFurnitureKit() {
  const kitFolder = 'kenney_furniture-kit';
  const modelsDir = join(ASSET, kitFolder, 'Models', 'GLTF format');
  const sideDir = join(ASSET, kitFolder, 'Side');
  const files = readdirSync(modelsDir).filter((f) => f.endsWith('.glb'));

  const entries = [];
  const skipped = [];

  for (const file of files.sort()) {
    const name = basename(file, '.glb');
    const cls = classifyFurniture(name);
    const fullPath = join(modelsDir, file);
    const bb = glbBBox(fullPath);
    if (!bb) {
      skipped.push({ name, reason: 'no POSITION accessor with min/max' });
      continue;
    }
    const preview = '/' + relative(ASSET, join(sideDir, name + '.png')).replaceAll('\\', '/');
    const previewExists = existsSync(join(sideDir, name + '.png'));

    entries.push({
      id: `furniture:${name}`,
      name,
      file: '/' + relative(ASSET, fullPath).replaceAll('\\', '/'),
      kind: cls.kind,
      mount: cls.mount,
      occupiesCells: false,
      footprintCells: null,
      sizeMeters: bb.size,
      bboxMin: bb.min,
      bboxMax: bb.max,
      baseY: +(-bb.min[1]).toFixed(4),
      preview: previewExists ? preview : null,
    });
  }

  return { entries, skipped };
}

// -----------------------------------------------------------------------------
// Write output
// -----------------------------------------------------------------------------

function writeManifest(filename, body) {
  const out = join(OUT, filename);
  writeFileSync(out, JSON.stringify(body, null, 2) + '\n', 'utf8');
  console.log(`  → wrote ${relative(REPO, out)}  (${body.entries.length} entries)`);
}

function textureVariants(kitFolder) {
  const base = `/${kitFolder}`;
  return [
    `${base}/Models/GLB format/Textures/colormap.png`,
    `${base}/Models/Textures/variation-a.png`,
    `${base}/Models/Textures/variation-b.png`,
  ];
}

function main() {
  console.log('Building 3D asset manifests…');

  console.log('\n[dungeon]');
  const dungeon = buildModularKit('kenney_modular-dungeon-kit_1.0', 'dungeon');
  writeManifest('dungeon.json', {
    kit: 'dungeon',
    cellMeters: CELL_METERS,
    textureVariants: textureVariants('kenney_modular-dungeon-kit_1.0'),
    entries: dungeon.entries,
  });
  if (dungeon.skipped.length) console.log('  skipped:', dungeon.skipped);

  console.log('\n[space]');
  const space = buildModularKit('kenney_modular-space-kit_1.0', 'space');
  writeManifest('space.json', {
    kit: 'space',
    cellMeters: CELL_METERS,
    textureVariants: textureVariants('kenney_modular-space-kit_1.0'),
    entries: space.entries,
  });
  if (space.skipped.length) console.log('  skipped:', space.skipped);

  console.log('\n[furniture]');
  const furniture = buildFurnitureKit();
  writeManifest('furniture.json', {
    kit: 'furniture',
    cellMeters: CELL_METERS,
    textureVariants: null,
    entries: furniture.entries,
  });
  if (furniture.skipped.length) console.log('  skipped:', furniture.skipped);

  // Aggregate stats
  const byKind = {};
  for (const list of [dungeon.entries, space.entries, furniture.entries]) {
    for (const e of list) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
  }
  console.log('\nTotals by kind:', byKind);
}

main();
