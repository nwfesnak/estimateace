/**
 * Server-side metering for the monthly AI allowances (rules in lib/ai-allowance.ts).
 *
 * Usage in a route (after auth / paywall / daily quota, before calling xAI):
 *
 *   const over = await reserveAiAllowance(request, ownerId, 'photo_estimate');
 *   if (over) return over;   // 402 { code: 'ai_allowance_reached', ... }
 *
 * and wrap the handler with withAiAllowanceRefund() so a failed AI call (any 4xx/5xx
 * response after the unit was reserved) gives the unit back.
 *
 * Failure policy: if the allowance tables are not installed yet (migration
 * supabase/ai-monthly-allowances-2026-11.sql not applied) or Supabase errors, the call
 * is ALLOWED and a warning is logged — the same "never lock paying users out on a DB
 * hiccup" rule as enforceAppAccess. The per-day caps in lib/rate-limit.ts still bound
 * spend in that case.
 */
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  AI_FEATURE_ORDER,
  allowancePeriod,
  allowanceReachedPayload,
  featureUsage,
  isAiFeature,
  isAllowanceEnforced,
  type AiFeature,
  type AllowancePeriod,
  type FeatureUsage,
} from '@/lib/ai-allowance';

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

type Reservation = { ownerId: string; periodStart: string; feature: AiFeature; count: number };
const reservations = new WeakMap<Request, Reservation[]>();

let warnedMissing = false;

/** PostgREST / Postgres codes for "table or function doesn't exist (yet)". */
export function isMissingSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  if (['PGRST202', 'PGRST205', '42P01', '42883'].includes(code)) return true;
  return /does not exist|could not find the (function|table)|schema cache/i.test(String(error.message || ''));
}

function logStoreError(label: string, error: { code?: string; message?: string } | null | undefined) {
  if (isMissingSchemaError(error)) {
    if (!warnedMissing) {
      warnedMissing = true;
      console.warn(
        `${label}: AI allowance tables missing — monthly allowances NOT enforced. Apply supabase/ai-monthly-allowances-2026-11.sql.`
      );
    }
    return;
  }
  console.warn(`${label}:`, error?.message || error);
}

/** The owner's current allowance period (billing-anchored, else signup anniversary). */
export async function loadAllowancePeriod(
  ownerId: string,
  admin: Admin | null = getSupabaseAdmin(),
  now: Date = new Date()
): Promise<AllowancePeriod> {
  if (!admin || !ownerId) return allowancePeriod(null, now);
  try {
    const { data } = await admin
      .from('subscriptions')
      .select('status, stripe_subscription_id, current_period_end, created_at, trial_ends_at')
      .eq('user_id', ownerId)
      .maybeSingle();
    const row = (data || null) as
      | {
          status?: string | null;
          stripe_subscription_id?: string | null;
          current_period_end?: string | null;
          created_at?: string | null;
          trial_ends_at?: string | null;
        }
      | null;
    return allowancePeriod(
      row
        ? {
            status: row.status,
            stripeSubscriptionId: row.stripe_subscription_id,
            currentPeriodEnd: row.current_period_end,
            createdAt: row.created_at,
            trialEndsAt: row.trial_ends_at,
          }
        : null,
      now
    );
  } catch {
    return allowancePeriod(null, now);
  }
}

/**
 * Take `count` units of `feature` for the workspace owner this period.
 * Returns a 402 NextResponse when the allowance (included + packs) is used up, else null.
 */
export async function reserveAiAllowance(
  request: Request,
  ownerId: string,
  feature: AiFeature,
  count = 1,
  deps: { admin?: Admin | null; now?: Date; env?: Record<string, string | undefined> } = {}
): Promise<NextResponse | null> {
  if (!ownerId || !isAiFeature(feature)) return null;
  if (!isAllowanceEnforced(deps.env)) return null;
  const admin = deps.admin === undefined ? getSupabaseAdmin() : deps.admin;
  if (!admin) return null;
  const period = await loadAllowancePeriod(ownerId, admin, deps.now);
  const n = Math.max(1, Math.floor(count) || 1);
  try {
    const { data, error } = await admin.rpc('ai_usage_reserve', {
      p_user_id: ownerId,
      p_period_start: period.periodStart,
      p_feature: feature,
      p_included: featureUsage(feature, 0, 0, period.tier).included,
      p_count: n,
    });
    if (error) {
      logStoreError('ai allowance reserve', error);
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as { allowed?: boolean; used?: number; bonus?: number } | undefined;
    if (!row) return null;
    if (row.allowed) {
      const list = reservations.get(request) || [];
      list.push({ ownerId, periodStart: period.periodStart, feature, count: n });
      reservations.set(request, list);
      return null;
    }
    const usage = featureUsage(feature, Number(row.used) || 0, Number(row.bonus) || 0, period.tier);
    return NextResponse.json(
      allowanceReachedPayload({
        feature,
        used: usage.used,
        limit: usage.limit,
        periodEnd: period.periodEnd,
        tier: period.tier,
        trialEndsAt: period.trialEndsAt,
      }),
      { status: 402, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (e) {
    console.warn('ai allowance reserve:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Give back every unit reserved on this request (the AI call failed). Best effort. */
export async function refundAiAllowance(request: Request, admin: Admin | null = getSupabaseAdmin()): Promise<number> {
  const list = reservations.get(request);
  if (!list?.length || !admin) return 0;
  reservations.delete(request);
  let refunded = 0;
  for (const r of list) {
    try {
      const { error } = await admin.rpc('ai_usage_refund', {
        p_user_id: r.ownerId,
        p_period_start: r.periodStart,
        p_feature: r.feature,
        p_count: r.count,
      });
      if (error) logStoreError('ai allowance refund', error);
      else refunded += r.count;
    } catch (e) {
      console.warn('ai allowance refund:', e instanceof Error ? e.message : e);
    }
  }
  return refunded;
}

/** True when this request reserved at least one unit (tests / diagnostics). */
export function hasAiReservation(request: Request): boolean {
  return Boolean(reservations.get(request)?.length);
}

/**
 * Wrap a route handler: if it returns an error status (or throws) after reserving
 * allowance units, the units are refunded. The 402 "allowance reached" response itself
 * reserves nothing, so it never refunds.
 */
export function withAiAllowanceRefund<R extends Request, A extends unknown[]>(
  handler: (request: R, ...rest: A) => Promise<Response>,
  refund: (request: Request) => Promise<unknown> = (r) => refundAiAllowance(r)
): (request: R, ...rest: A) => Promise<Response> {
  return async (request: R, ...rest: A) => {
    let res: Response;
    try {
      res = await handler(request, ...rest);
    } catch (e) {
      await refund(request);
      throw e;
    }
    if (res.status >= 400) await refund(request);
    return res;
  };
}

export type AiUsageSummary = {
  available: boolean;
  enforced: boolean;
  period: AllowancePeriod;
  features: FeatureUsage[];
};

/** All features' usage for the owner this period (for the Billing meter / warnings). */
export async function loadAiUsageSummary(
  ownerId: string,
  deps: { admin?: Admin | null; now?: Date; env?: Record<string, string | undefined> } = {}
): Promise<AiUsageSummary> {
  const admin = deps.admin === undefined ? getSupabaseAdmin() : deps.admin;
  const period = await loadAllowancePeriod(ownerId, admin, deps.now);
  const enforced = isAllowanceEnforced(deps.env);
  const empty = AI_FEATURE_ORDER.map((f) => featureUsage(f, 0, 0, period.tier));
  if (!admin || !ownerId) return { available: false, enforced, period, features: empty };
  try {
    const { data, error } = await admin
      .from('ai_usage_monthly')
      .select('feature, used, bonus')
      .eq('user_id', ownerId)
      .eq('period_start', period.periodStart);
    if (error) {
      logStoreError('ai allowance summary', error);
      return { available: false, enforced, period, features: empty };
    }
    const rows = (data || []) as Array<{ feature: string; used: number; bonus: number }>;
    const features = AI_FEATURE_ORDER.map((f) => {
      const r = rows.find((x) => x.feature === f);
      return featureUsage(f, Number(r?.used) || 0, Number(r?.bonus) || 0, period.tier);
    });
    return { available: true, enforced, period, features };
  } catch (e) {
    console.warn('ai allowance summary:', e instanceof Error ? e.message : e);
    return { available: false, enforced, period, features: empty };
  }
}

/** Purchased receptionist minutes for a receptionist usage period (0 if none / not installed). */
export async function loadReceptionistBonusMinutes(
  ownerId: string,
  periodStart: string,
  admin: Admin | null = getSupabaseAdmin()
): Promise<number> {
  if (!admin || !ownerId) return 0;
  try {
    const { data, error } = await admin
      .from('ai_usage_monthly')
      .select('bonus')
      .eq('user_id', ownerId)
      .eq('period_start', periodStart)
      .eq('feature', 'receptionist_minutes')
      .maybeSingle();
    if (error) {
      logStoreError('receptionist bonus minutes', error);
      return 0;
    }
    return Math.max(0, Number((data as { bonus?: number } | null)?.bonus) || 0);
  } catch {
    return 0;
  }
}
