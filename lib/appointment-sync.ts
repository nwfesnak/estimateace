/**
 * Shared calendar sync rules (/api/appointments/sync).
 *
 * The company calendar lives on the OWNER's settings row (SETTINGS-<ownerId>.profile._appointments).
 * Crew logins act in the owner's workspace, so a crew member's appointments are written to that
 * same row (never to a SETTINGS row of the crew login's own). Several devices (owner + crew) can
 * save at the same time, so a save is a MERGE, not a replace:
 *   - appointments in the request win over the stored copy with the same id
 *   - stored appointments the request does not mention are kept
 *   - ids listed in `removedIds` are deleted, and remembered as removed so a stale device
 *     cannot bring them back
 */
import type { StoredAppointment } from '@/lib/appointment-reminders';

export const MAX_APPOINTMENTS = 2000;
export const MAX_REMOVED_APPOINTMENT_IDS = 200;
/** Profile key on SETTINGS-<ownerId> holding recently deleted appointment ids. */
export const REMOVED_APPOINTMENTS_KEY = '_removedAppointmentIds';

type AppointmentLike = StoredAppointment & Record<string, unknown>;

export function sanitizeAppointmentList(raw: unknown): AppointmentLike[] {
  if (!Array.isArray(raw)) return [];
  const out: AppointmentLike[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const a = item as Record<string, unknown>;
    const id = String(a.id ?? '').trim();
    if (!id) continue;
    out.push({ ...a, id } as AppointmentLike);
    if (out.length >= MAX_APPOINTMENTS) break;
  }
  return out;
}

export function sanitizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  return [...new Set(ids)];
}

export type MergeAppointmentsInput = {
  stored: unknown;
  incoming: unknown;
  removedIds?: unknown;
  previouslyRemoved?: unknown;
};

export function mergeAppointmentLists(input: MergeAppointmentsInput): {
  appointments: AppointmentLike[];
  removedIds: string[];
} {
  const stored = sanitizeAppointmentList(input.stored);
  const incoming = sanitizeAppointmentList(input.incoming);
  const removedNow = sanitizeIdList(input.removedIds);
  const removed = [...new Set([...sanitizeIdList(input.previouslyRemoved), ...removedNow])].slice(
    -MAX_REMOVED_APPOINTMENT_IDS
  );
  const gone = new Set(removed);

  const seen = new Set<string>();
  const appointments: AppointmentLike[] = [];
  for (const a of incoming) {
    if (gone.has(a.id) || seen.has(a.id)) continue;
    seen.add(a.id);
    appointments.push(a);
  }
  for (const a of stored) {
    if (gone.has(a.id) || seen.has(a.id)) continue;
    seen.add(a.id);
    appointments.push(a);
  }
  return { appointments: appointments.slice(0, MAX_APPOINTMENTS), removedIds: removed };
}

/**
 * Client side: fold the server's calendar into this device's list. The server copy wins for
 * ids on both sides; ids the server says were deleted are dropped; local-only ones are kept
 * (they are pushed on the next save).
 */
export function mergeServerAppointmentsIntoLocal<T extends { id: string; notify?: unknown }>(
  local: T[],
  server: T[],
  removedIds: string[]
): T[] {
  const gone = new Set(removedIds);
  const byId = new Map<string, T>();
  for (const a of local) if (a && a.id && !gone.has(a.id)) byId.set(a.id, a);
  for (const a of server) {
    if (!a || !a.id || gone.has(a.id)) continue;
    const prev = byId.get(a.id);
    byId.set(a.id, prev && a.notify == null && prev.notify != null ? { ...a, notify: prev.notify } : a);
  }
  return [...byId.values()];
}
