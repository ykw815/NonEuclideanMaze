import { baseUrl } from './baseUrl';
import { normalizeRoom, type RoomTemplate } from './roomTemplate';

function listUrl(): string {
  return import.meta.env.DEV ? baseUrl('api/rooms') : baseUrl('rooms/index.json');
}

function itemUrl(id: string): string {
  return import.meta.env.DEV
    ? baseUrl(`api/rooms/${encodeURIComponent(id)}`)
    : baseUrl(`rooms/${encodeURIComponent(id)}.json`);
}

export async function loadRoomList(): Promise<string[]> {
  const res = await fetch(listUrl());
  if (!res.ok) throw new Error(`GET ${listUrl()} failed: ${res.status}`);
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

export async function loadRoom(id: string): Promise<RoomTemplate> {
  const url = itemUrl(id);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
  const raw = (await res.json()) as Record<string, unknown> & { id: string };
  return normalizeRoom(raw);
}
