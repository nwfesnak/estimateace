/**
 * One-time EA credit packs + receptionist minute packs (Stripe Checkout, mode "payment"). Server only.
 *
 *  - Checkout: POST /api/billing/ai-pack → session with metadata.purpose = 'ai_pack'.
 *    No subscription is created, so free trials are untouched.
 *  - Credit: checkout.session.completed (webhook) or the success-page sync calls
 *    grantAiPackFromCheckout(), which adds the pack's credits to the CURRENT period's
 *    ai_credits wallet bonus via ai_pack_grant (idempotent on the Checkout Session id).
 *  - Receptionist +50 min packs credit the AI Receptionist add-on's billing period.
 */
import type Stripe from 'stripe';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { AI_PACKS, isAiPackKey, type AiPackKey } from '@/lib/ai-allowance';
import { loadAllowancePeriod } from '@/lib/ai-allowance-store';
import { currentUsagePeriod } from '@/lib/receptionist-usage';

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export const AI_PACK_PURPOSE = 'ai_pack';

export function aiPackCheckoutMetadata(userId: string, packKey: AiPackKey): Record<string, string> {
  return {
    purpose: AI_PACK_PURPOSE,
    pack_key: packKey,
    supabase_user_id: userId,
    // Never let the SaaS-subscription branches of the webhook touch this session.
    saas_billing: 'false',
  };
}

export type GrantResult =
  | { ok: true; granted: boolean; packKey: AiPackKey; periodStart: string }
  | { ok: false; error: string; retry: boolean };

/** Validate a completed pack Checkout Session and credit it once. */
export async function grantAiPackFromCheckout(
  session: Pick<
    Stripe.Checkout.Session,
    'id' | 'mode' | 'payment_status' | 'metadata' | 'client_reference_id' | 'amount_total' | 'currency' | 'payment_intent'
  >,
  deps: {
    admin?: Admin | null;
    allowancePeriodStart?: (userId: string) => Promise<string>;
    receptionistPeriodStart?: (userId: string) => Promise<string>;
  } = {}
): Promise<GrantResult> {
  const meta = session.metadata || {};
  if (meta.purpose !== AI_PACK_PURPOSE) return { ok: false, error: 'not an AI pack session', retry: false };
  const packKey = String(meta.pack_key || '');
  if (!isAiPackKey(packKey)) return { ok: false, error: `unknown pack ${packKey}`, retry: false };
  const userId = String(meta.supabase_user_id || session.client_reference_id || '').trim();
  if (!userId) return { ok: false, error: 'missing user id', retry: false };
  if (session.mode !== 'payment') return { ok: false, error: `unexpected mode ${session.mode}`, retry: false };
  // Card payments are 'paid' on completion; anything else waits for async_payment_succeeded.
  if (session.payment_status !== 'paid') return { ok: false, error: `not paid (${session.payment_status})`, retry: false };
  const pack = AI_PACKS[packKey];
  if (String(session.currency || 'usd').toLowerCase() !== 'usd' || Number(session.amount_total) < pack.priceCents) {
    return { ok: false, error: `amount mismatch ${session.amount_total} ${session.currency}`, retry: false };
  }

  const admin = deps.admin === undefined ? getSupabaseAdmin() : deps.admin;
  if (!admin) return { ok: false, error: 'no admin client', retry: true };

  const periodStart = pack.requiresReceptionistAddon
    ? await (deps.receptionistPeriodStart || (async (u) => (await currentUsagePeriod(u)).periodStart))(userId)
    : await (deps.allowancePeriodStart || (async (u) => (await loadAllowancePeriod(u, admin)).periodStart))(userId);

  const paymentIntent =
    typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null;
  const { data, error } = await admin.rpc('ai_pack_grant', {
    p_session_id: session.id,
    p_user_id: userId,
    p_pack_key: packKey,
    p_period_start: periodStart,
    p_credits: pack.credits,
    p_amount_cents: Number(session.amount_total) || pack.priceCents,
    p_payment_intent_id: paymentIntent,
  });
  // Error (e.g. migration not applied yet) → ask Stripe to retry; the grant is idempotent.
  if (error) return { ok: false, error: error.message || 'grant failed', retry: true };
  return { ok: true, granted: data === true, packKey, periodStart };
}
