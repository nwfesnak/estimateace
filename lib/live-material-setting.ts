/**
 * Server check for the Profile toggle "Live online material prices" (default OFF).
 * Reads the workspace owner's company profile JSON (estimates.id = SETTINGS-<owner id>).
 * Any error or missing row means OFF, so the quote stays on built-in pricing.
 */
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { liveMaterialPricesEnabled } from '@/lib/live-materials-shared';

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export async function loadLiveMaterialPricesEnabled(
  ownerId: string,
  admin: Admin | null = getSupabaseAdmin()
): Promise<boolean> {
  if (!ownerId || !admin) return false;
  try {
    const { data, error } = await admin
      .from('estimates')
      .select('profile')
      .eq('id', `SETTINGS-${ownerId}`)
      .maybeSingle();
    if (error || !data) return false;
    return liveMaterialPricesEnabled((data as { profile?: unknown }).profile);
  } catch {
    return false;
  }
}
