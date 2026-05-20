import { normalizeRoom3D, type RoomTemplate3D } from './roomTemplate3d';

export async function loadRoom3DList(): Promise<string[]> {
  const res = await fetch('/api/rooms3d');
  if (!res.ok) throw new Error(`GET /api/rooms3d failed: ${res.status}`);
  const data = (await res.json()) as { ids: string[] };
  return data.ids;
}

export async function loadRoom3D(id: string): Promise<RoomTemplate3D> {
  const res = await fetch(`/api/rooms3d/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`GET /api/rooms3d/${id} failed: ${res.status}`);
  const raw = (await res.json()) as Record<string, unknown> & { id: string };
  return normalizeRoom3D(raw);
}

export async function saveRoom3D(room: RoomTemplate3D): Promise<void> {
  const res = await fetch(`/api/rooms3d/${encodeURIComponent(room.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(room),
  });
  if (!res.ok) throw new Error(await res.text());
}

export async function deleteRoom3D(id: string): Promise<void> {
  const res = await fetch(`/api/rooms3d/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}
