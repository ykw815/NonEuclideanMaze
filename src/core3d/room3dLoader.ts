import { baseUrl } from '../core/baseUrl';
import { normalizeRoom3D, type RoomTemplate3D } from './roomTemplate3d';

function listUrl(): string {
  return import.meta.env.DEV ? baseUrl('api/rooms3d') : baseUrl('rooms3d/index.json');
}

function itemUrl(id: string): string {
  return import.meta.env.DEV
    ? baseUrl(`api/rooms3d/${encodeURIComponent(id)}`)
    : baseUrl(`rooms3d/${encodeURIComponent(id)}.json`);
}

export async function loadRoom3DList(): Promise<string[]> {
  const res = await fetch(listUrl());
  if (!res.ok) throw new Error(`GET ${listUrl()} failed: ${res.status}`);
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

export async function loadRoom3D(id: string): Promise<RoomTemplate3D> {
  const url = itemUrl(id);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
  const raw = (await res.json()) as Record<string, unknown> & { id: string };
  return normalizeRoom3D(raw);
}

export async function saveRoom3D(room: RoomTemplate3D): Promise<void> {
  const res = await fetch(itemUrl(room.id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(room),
  });
  if (!res.ok) throw new Error(await res.text());
}

export async function deleteRoom3D(id: string): Promise<void> {
  const res = await fetch(itemUrl(id), { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}
