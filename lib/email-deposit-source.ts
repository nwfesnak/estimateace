/**
 * Where the "Deposit due" line in the estimate email / text gets its numbers.
 *
 * The public approve page (/api/client/document) reads the deposit %, the "ask for a deposit"
 * switch, the minimum and the card-fee settings from the SAVED estimate (estimates.profile, the
 * per-estimate copy from #107/#108) and only falls back to the company SETTINGS row for legacy
 * estimates. The email used to trust whatever the browser put in the request body instead, which is
 * the editor's in-memory copy. When the company deposit was changed in Profile while the estimate
 * was open, the saved estimate (and the editor copy) kept the old % until a later save, so the
 * email said 10% while the link said 50%.
 *
 * This module gives the send route the same source as the approve page.
 */
import { resolveJobSettingsFromDoc } from '@/lib/job-settings-snapshot';

export type StoredSendSettings = {
  depositPercent: number;
  showDepositOnApproval: boolean;
  depositMinimumAmount: number;
  chargeCCFee: boolean;
  ccFeePercentage: number;
};

/** Same resolution the approve page does: saved estimate wins, company settings fill legacy gaps. */
export function resolveStoredSendSettings(
  docProfile: unknown,
  settingsProfile: unknown
): StoredSendSettings {
  const snap = resolveJobSettingsFromDoc(docProfile, settingsProfile);
  return {
    depositPercent: Number(snap.depositPercentage) || 0,
    showDepositOnApproval: snap.showDepositOnApproval !== false,
    depositMinimumAmount: Math.max(0, Number(snap.depositMinimumAmount) || 0),
    chargeCCFee: snap.chargeCCFee === true,
    ccFeePercentage: Number(snap.ccFeePercentage) || 0,
  };
}

type AdminLike = { from: (table: string) => any };

/**
 * Load the saved estimate (same lookup order as /api/client/document) and the company settings row,
 * and return the settings the approve page will show. Returns null when the estimate is not saved
 * yet (brand-new draft) or the lookup fails: the caller then keeps the values from the editor.
 */
export async function loadStoredSendSettings(
  admin: AdminLike | null | undefined,
  ownerUserId: string,
  invoiceNumber: string
): Promise<StoredSendSettings | null> {
  if (!admin || !ownerUserId || !invoiceNumber || invoiceNumber === 'N/A') return null;
  try {
    let row: any = null;
    const byId = await admin
      .from('estimates')
      .select('profile')
      .eq('id', invoiceNumber)
      .eq('user_id', ownerUserId)
      .maybeSingle();
    if (byId?.data) row = byId.data;
    if (!row) {
      const byNum = await admin
        .from('estimates')
        .select('profile')
        .eq('user_id', ownerUserId)
        .eq('invoiceNumber', invoiceNumber)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      row = byNum?.data || null;
    }
    if (!row) return null;
    const { data: settingsRow } = await admin
      .from('estimates')
      .select('profile')
      .eq('id', `SETTINGS-${ownerUserId}`)
      .maybeSingle();
    return resolveStoredSendSettings(row.profile || {}, settingsRow?.profile || {});
  } catch {
    return null;
  }
}
