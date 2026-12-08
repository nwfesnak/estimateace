/**
 * Server-only read / compare-and-set write of the per-invoice notification state stored in
 * the company SETTINGS-<ownerId> profile JSON. Never throws: callers treat it as best-effort.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  readInvoiceNotificationState,
  type InvoiceNotificationStateMap,
} from '@/lib/invoice-notification-state';

export function settingsRowId(ownerUserId: string): string {
  return `SETTINGS-${ownerUserId}`;
}

function profileOf(row: { profile?: unknown } | null | undefined): Record<string, unknown> {
  const raw = row?.profile;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
  }
  return {};
}

export async function loadInvoiceNotificationState(
  admin: SupabaseClient,
  ownerUserId: string
): Promise<InvoiceNotificationStateMap> {
  try {
    const { data } = await admin
      .from('estimates')
      .select('profile')
      .eq('id', settingsRowId(ownerUserId))
      .maybeSingle();
    return readInvoiceNotificationState(profileOf(data as { profile?: unknown } | null));
  } catch {
    return {};
  }
}

/**
 * Read the SETTINGS profile, apply `mutate`, and write it back only if nobody else changed
 * the row in between (compare-and-set on updated_at). Retries a few times.
 */
export async function updateSettingsProfile(
  admin: SupabaseClient,
  ownerUserId: string,
  mutate: (profile: Record<string, unknown>) => Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  const sid = settingsRowId(ownerUserId);
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: row, error: readErr } = await admin
      .from('estimates')
      .select('id, user_id, profile, updated_at')
      .eq('id', sid)
      .maybeSingle();
    if (readErr) return { ok: false, error: readErr.message };
    if (row && String((row as { user_id?: unknown }).user_id) !== String(ownerUserId)) {
      return { ok: false, error: 'Settings row belongs to another account.' };
    }
    const prevProfile = profileOf(row as { profile?: unknown } | null);
    const nextProfile = mutate(prevProfile);
    if (nextProfile === prevProfile) return { ok: true };
    const nowIso = new Date().toISOString();
    if (!row) {
      const { error: insErr } = await admin.from('estimates').insert({
        id: sid,
        user_id: ownerUserId,
        jobName: '__settings__',
        documentType: 'settings',
        items: [],
        profile: nextProfile,
        updated_at: nowIso,
      });
      if (!insErr) return { ok: true };
      if ((insErr as { code?: string }).code === '23505') continue; // created concurrently: re-read
      return { ok: false, error: insErr.message };
    }
    let q = admin
      .from('estimates')
      .update({ profile: nextProfile, updated_at: nowIso })
      .eq('id', sid)
      .eq('user_id', ownerUserId);
    const prevUpdated = (row as { updated_at?: unknown }).updated_at;
    q = prevUpdated ? q.eq('updated_at', prevUpdated as string) : q.is('updated_at', null);
    const { data: written, error: writeErr } = await q.select('id');
    if (writeErr) return { ok: false, error: writeErr.message };
    if (Array.isArray(written) && written.length > 0) return { ok: true };
    // Someone else saved SETTINGS in between: read again and re-apply.
  }
  return { ok: false, error: 'Settings changed at the same time. Try again.' };
}
