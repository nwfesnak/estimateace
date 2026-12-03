/**
 * Remembers which emails / phone numbers already had an EstimateAce free trial, even
 * after the account is deleted, so delete + re-sign-up can't start another free trial
 * (rules + normalization in lib/signup-guard.ts).
 *
 * Storage: public.trial_identity_history (supabase/signup-abuse-guards-2026-12.sql):
 * sha256 identity hashes only, service-role only, intentionally NOT removed by the
 * account purge.
 *
 * Failure policy: if the table is not installed yet (migration not applied) or Supabase
 * errors, eligibility checks fail OPEN (trial allowed, same as before this change) and a
 * warning is logged, so a database problem never blocks legitimate signups.
 */
import {
  isDisposableEmail,
  trialIdentities,
  type TrialBlockReason,
  type TrialIdentity,
  type TrialIdentityKind,
} from '@/lib/signup-guard';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped service-role client
type Admin = any;

export const TRIAL_HISTORY_TABLE = 'trial_identity_history';

export type TrialEligibility = {
  eligible: boolean;
  reason?: TrialBlockReason;
  /** For reason 'prior_trial': which identity already had a trial (email, phone, or both). */
  matched?: TrialIdentityKind[];
  unavailable?: boolean;
};

export function isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  return /does not exist|could not find the table/i.test(String(error.message || ''));
}

/**
 * Can this account get a free trial (6-month promo spot or a card trial)?
 * Not when the email is disposable, or when its email / phone already had a trial on a
 * DIFFERENT account (the same account re-checking is fine).
 */
export async function checkTrialEligibility(
  admin: Admin,
  input: { userId: string; email?: string | null; phones?: Array<string | null | undefined> }
): Promise<TrialEligibility> {
  if (isDisposableEmail(input.email)) return { eligible: false, reason: 'disposable_email' };
  const ids = trialIdentities({ email: input.email, phones: input.phones });
  if (!admin || ids.length === 0) return { eligible: true };
  try {
    const { data, error } = await admin
      .from(TRIAL_HISTORY_TABLE)
      .select('identity_hash, first_user_id')
      .in(
        'identity_hash',
        ids.map((i) => i.hash)
      );
    if (error) {
      console.warn(
        isMissingTableError(error)
          ? 'trial history table missing: repeat-trial block NOT enforced. Apply supabase/signup-abuse-guards-2026-12.sql.'
          : `trial history check failed (allowing trial): ${error.message || error}`
      );
      return { eligible: true, unavailable: true };
    }
    const rows = (data || []) as Array<{ identity_hash: string; first_user_id: string | null }>;
    const kindOf = new Map(ids.map((i) => [i.hash, i.kind]));
    const matched = [
      ...new Set(
        rows
          .filter((r) => !r.first_user_id || r.first_user_id !== input.userId)
          .map((r) => kindOf.get(r.identity_hash))
          .filter((k): k is TrialIdentityKind => Boolean(k))
      ),
    ].sort();
    return matched.length ? { eligible: false, reason: 'prior_trial', matched } : { eligible: true };
  } catch (e) {
    console.warn('trial history check failed (allowing trial):', e instanceof Error ? e.message : e);
    return { eligible: true, unavailable: true };
  }
}

export type RecordResult = { ok: boolean; missingTable?: boolean; error?: string };

/** Remember this account's email / phone as "had a free trial". First writer wins; idempotent. */
export async function recordTrialIdentities(
  admin: Admin,
  input: { userId: string; email?: string | null; phones?: Array<string | null | undefined>; offer?: string | null }
): Promise<RecordResult> {
  const ids: TrialIdentity[] = trialIdentities({ email: input.email, phones: input.phones });
  if (!admin || ids.length === 0) return { ok: true };
  try {
    const now = new Date().toISOString();
    const { error } = await admin.from(TRIAL_HISTORY_TABLE).upsert(
      ids.map((i) => ({
        identity_hash: i.hash,
        kind: i.kind,
        first_user_id: input.userId || null,
        offer: String(input.offer || '').slice(0, 40) || null,
        first_trial_at: now,
      })),
      { onConflict: 'identity_hash', ignoreDuplicates: true }
    );
    if (error) {
      const missingTable = isMissingTableError(error);
      console.warn(`record trial history${missingTable ? ' (table missing)' : ''}:`, error.message || error);
      return { ok: false, missingTable, error: error.message || String(error) };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Phones a user typed at signup (user_metadata.phone) and on their profile. */
export function signupPhones(user: { user_metadata?: Record<string, unknown> | null } | null | undefined, ...extra: Array<string | null | undefined>): string[] {
  const meta = (user?.user_metadata || {}) as Record<string, unknown>;
  return [String(meta.phone || ''), ...extra.map((p) => String(p || ''))].filter((p) => p.trim());
}

/**
 * Account purge step: if this account ever had a free trial (app trial end date, a Stripe
 * subscription, or a promo spot), remember its email / phones before the data is deleted.
 * Throws on a real database error so the purge stops and the daily cron retries; a missing
 * table (migration not applied yet) is logged and skipped so purges keep working.
 */
export async function rememberTrialBeforePurge(admin: Admin, userId: string): Promise<{ recorded: boolean }> {
  const { data: sub, error: subErr } = await admin
    .from('subscriptions')
    .select('trial_ends_at, stripe_subscription_id, status')
    .eq('user_id', userId)
    .maybeSingle();
  if (subErr) throw new Error(`trial history: read subscriptions: ${subErr.message || subErr}`);
  const { data: promos, error: promoErr } = await admin
    .from('promo_redemptions')
    .select('promo')
    .eq('user_id', userId);
  if (promoErr && !isMissingTableError(promoErr)) {
    throw new Error(`trial history: read promo_redemptions: ${promoErr.message || promoErr}`);
  }
  const hadTrial = Boolean(
    (sub && (sub.trial_ends_at || sub.stripe_subscription_id)) ||
      (Array.isArray(promos) && promos.length > 0)
  );
  if (!hadTrial) return { recorded: false };

  const { data: authData } = await admin.auth.admin.getUserById(userId);
  const user = authData?.user || null;
  const { data: settings } = await admin
    .from('estimates')
    .select('profile')
    .eq('id', `SETTINGS-${userId}`)
    .maybeSingle();
  const profilePhone =
    settings?.profile && typeof settings.profile === 'object' ? String((settings.profile as Record<string, unknown>).phone || '') : '';
  const offer = Array.isArray(promos) && promos[0]?.promo ? String(promos[0].promo) : sub?.stripe_subscription_id ? 'card' : 'trial';
  const res = await recordTrialIdentities(admin, {
    userId,
    email: user?.email || '',
    phones: signupPhones(user, profilePhone),
    offer,
  });
  if (!res.ok && !res.missingTable) throw new Error(`trial history: ${res.error}`);
  return { recorded: res.ok };
}

/** Look up the login's email / signup phone and remember them (best effort; never throws). */
export async function recordTrialForUserId(admin: Admin, userId: string, offer: string): Promise<RecordResult> {
  try {
    if (!admin || !userId) return { ok: false, error: 'no admin or user' };
    const { data } = await admin.auth.admin.getUserById(userId);
    const user = data?.user || null;
    if (!user) return { ok: false, error: 'user not found' };
    return await recordTrialIdentities(admin, { userId, email: user.email || '', phones: signupPhones(user), offer });
  } catch (e) {
    console.warn('record trial history:', e instanceof Error ? e.message : e);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
