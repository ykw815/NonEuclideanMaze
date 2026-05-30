// Metadata for the Kenney 1-bit pack tilesheet used by the 2D renderer and
// editor. See CLAUDE.md "Asset Plan" for source / authorship.

import { baseUrl } from './baseUrl';

export const TILESET_URL = baseUrl('kenney_1-bit-pack/Tilesheet/colored_packed.png');
// Same layout as TILESET_URL but with transparent backgrounds — used for
// overlays (player sprite, locked-door icon) that need to sit on top of room
// tiles without occluding them.
export const TILESET_TRANSPARENT_URL = baseUrl(
  'kenney_1-bit-pack/Tilesheet/colored-transparent_packed.png',
);
export const TILE_SIZE = 16;          // px per tile in the source image
export const TILE_COLS = 49;
export const TILE_ROWS = 22;
export const TILE_COUNT = TILE_COLS * TILE_ROWS;
export const TILESET_PX_WIDTH = TILE_COLS * TILE_SIZE;   // 784
export const TILESET_PX_HEIGHT = TILE_ROWS * TILE_SIZE;  // 352

export function tilePixelOffset(tileId: number): { x: number; y: number } {
  const col = tileId % TILE_COLS;
  const row = Math.floor(tileId / TILE_COLS);
  return { x: col * TILE_SIZE, y: row * TILE_SIZE };
}

export function tileIdFromColRow(col: number, row: number): number {
  return row * TILE_COLS + col;
}

export function isValidTileId(tileId: number): boolean {
  return Number.isInteger(tileId) && tileId >= 0 && tileId < TILE_COUNT;
}
