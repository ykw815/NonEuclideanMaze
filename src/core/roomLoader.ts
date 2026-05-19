import { normalizeRoom, type RoomTemplate } from './roomTemplate';

export async function loadRoomList(): Promise<string[]> {
  const res = await fetch('/api/rooms');
  if (!res.ok) throw new Error(`GET /api/rooms failed: ${res.status}`);
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

export async function loadRoom(id: string): Promise<RoomTemplate> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`GET /api/rooms/${id} failed: ${res.status}`);
  const raw = (await res.json()) as Record<string, unknown> & { id: string };
  return normalizeRoom(raw);
}
