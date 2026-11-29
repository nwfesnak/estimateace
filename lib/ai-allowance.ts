/**
 * Monthly AI allowances on the $29.99 plan (and the 6-month promo / trials).
 *
 * Pure rules only (no Supabase / Next imports) so the browser, the server and the tests
 * share them. Server metering lives in lib/ai-allowance-store.ts.
 *
 *  - Every workspace owner gets ALLOWANCE units per feature per allowance period. Crew
 *    share their owner's allowance (same as the existing daily caps).
 *  - One-time packs add "bonus" units to the CURRENT period only (no rollover).
 *  - The per-day abuse caps in lib/rate-limit.ts (AI_LIMITS) stay in place underneath.
 *
 * Period choice (documented for support):
 *  - Paid Stripe subscription (monthly or yearly, incl. a card trial): monthly windows
 *    anchored to the subscription's renewal day, e.g. renews the 14th → allowance resets
 *    on the 14th of every month. Yearly members get the same MONTHLY allowance.
 *  - No Stripe subscription (6-month promo, card-free trials, comped accounts):
 *    monthly windows from the signup date (subscriptions.created_at), i.e. the
 *    "signup anniversary" described on website/whats-included.html.
 *  - Neither known: calendar month in America/New_York (resets on the 1st).
 *
 * Tiers (Nathan, 2026-11-29 5:57 PM ET): every free-trial account that has not paid yet
 * — the standard card trial (14-day / 2-month, Stripe status "trialing") and the card-free
 * 6-month promo — gets the smaller AI_TRIAL_ALLOWANCES so a trial can't run up a large xAI
 * bill. Once the $29.99 plan is paid (status active / past_due) the full AI_ALLOWANCES
 * apply. A card trial's last allowance window ends on the trial end date (Stripe's
 * current_period_end), so the first paid month starts a fresh, full window. Trial
 * numbers are shown in the app only; the public What's included page doesn't list them.
 */

export const ALLOWANCE_TIME_ZONE = 'America/New_York';

export type AiFeature =
  | 'text_quote'
  | 'photo_estimate'
  | 'photo_analyze'
  | 'line_rewrite'
  | 'receipt_scan'
  | 'job_render'
  | 'translation'
  | 'receptionist_message';

/** Approved by Nathan 2026-11-29 (units per account per month). */
export const AI_ALLOWANCES: Record<AiFeature, { label: string; unit: string; included: number }> = {
  text_quote: { label: 'Text AI quotes', unit: 'quotes', included: 60 },
  photo_estimate: { label: 'Photo estimates', unit: 'estimates', included: 20 },
  photo_analyze: { label: 'Single-photo analyzes', unit: 'analyzes', included: 15 },
  line_rewrite: { label: 'Line rewrites', unit: 'rewrites', included: 25 },
  receipt_scan: { label: 'Receipt scans', unit: 'scans', included: 10 },
  job_render: { label: 'Job renders', unit: 'renders', included: 10 },
  translation: { label: 'Translations', unit: 'translations', included: 50 },
  receptionist_message: { label: 'In-app receptionist messages', unit: 'messages', included: 20 },
};

/**
 * Free-trial allowances (about 40% of paid), per account per month. Approved direction by
 * Nathan 2026-11-29; numbers proposed in PR #97. Not published on the marketing page.
 */
export const AI_TRIAL_ALLOWANCES: Record<AiFeature, number> = {
  text_quote: 25,
  photo_estimate: 8,
  photo_analyze: 6,
  line_rewrite: 10,
  receipt_scan: 4,
  job_render: 4,
  translation: 20,
  receptionist_message: 8,
};

export type AllowanceTier = 'paid' | 'trial';

/** Included units for a feature on a tier (paid = AI_ALLOWANCES, trial = AI_TRIAL_ALLOWANCES). */
export function includedFor(feature: AiFeature, tier: AllowanceTier = 'paid'): number {
  return tier === 'trial' ? AI_TRIAL_ALLOWANCES[feature] : AI_ALLOWANCES[feature].included;
}

export const AI_FEATURE_ORDER = Object.keys(AI_ALLOWANCES) as AiFeature[];

export function isAiFeature(v: unknown): v is AiFeature {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(AI_ALLOWANCES, v);
}

/** Usage at or above this percent shows the in-app warning. */
export const WARN_PERCENT = 80;

/** Kill switch: AI_MONTHLY_ALLOWANCES=off disables monthly metering (daily caps stay). */
export function isAllowanceEnforced(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.AI_MONTHLY_ALLOWANCES || '').trim().toLowerCase() !== 'off';
}

// ---------------------------------------------------------------------------
// One-time packs (Stripe live products created 2026-11-29; IDs overridable by env)
// ---------------------------------------------------------------------------

export type AiPackKey = 'photo_25' | 'estimate_40_10' | 'render_25' | 'receptionist_50';
export type PackCreditKey = AiFeature | 'receptionist_minutes';

export type AiPack = {
  key: AiPackKey;
  name: string;
  short: string;
  priceCents: number;
  priceDisplay: string;
  credits: Partial<Record<PackCreditKey, number>>;
  priceEnv: string;
  defaultPriceId: string;
  /** Only for accounts with the AI Phone Receptionist add-on. */
  requiresReceptionistAddon?: boolean;
};

export const AI_PACKS: Record<AiPackKey, AiPack> = {
  photo_25: {
    key: 'photo_25',
    name: 'EstimateAce Photo Pack (+25 photo estimates)',
    short: '+25 photo estimates',
    priceCents: 799,
    priceDisplay: '$7.99',
    credits: { photo_estimate: 25 },
    priceEnv: 'STRIPE_PRICE_ID_AI_PACK_PHOTO_25',
    defaultPriceId: 'price_1UhGTbAiPEmDowjcXcGsFQOx',
  },
  estimate_40_10: {
    key: 'estimate_40_10',
    name: 'EstimateAce Estimate Pack (+40 AI quotes, +10 photo analyzes)',
    short: '+40 AI quotes & +10 photo analyzes',
    priceCents: 999,
    priceDisplay: '$9.99',
    credits: { text_quote: 40, photo_analyze: 10 },
    priceEnv: 'STRIPE_PRICE_ID_AI_PACK_ESTIMATE_40_10',
    defaultPriceId: 'price_1UhGTgAiPEmDowjcuz5ZDhSi',
  },
  render_25: {
    key: 'render_25',
    name: 'EstimateAce Render Pack (+25 renders)',
    short: '+25 job renders',
    priceCents: 499,
    priceDisplay: '$4.99',
    credits: { job_render: 25 },
    priceEnv: 'STRIPE_PRICE_ID_AI_PACK_RENDER_25',
    defaultPriceId: 'price_1UhGTjAiPEmDowjc81fFcEOz',
  },
  receptionist_50: {
    key: 'receptionist_50',
    name: 'EstimateAce Receptionist Minutes (+50 min)',
    short: '+50 AI receptionist minutes',
    priceCents: 1999,
    priceDisplay: '$19.99',
    credits: { receptionist_minutes: 50 },
    priceEnv: 'STRIPE_PRICE_ID_AI_PACK_RECEPTIONIST_50',
    defaultPriceId: 'price_1UhGTlAiPEmDowjcplVbZEEf',
    requiresReceptionistAddon: true,
  },
};

export const AI_PACK_ORDER: AiPackKey[] = ['photo_25', 'estimate_40_10', 'render_25', 'receptionist_50'];

export function isAiPackKey(v: unknown): v is AiPackKey {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(AI_PACKS, v);
}

export function packPriceId(key: AiPackKey, env: Record<string, string | undefined> = process.env): string {
  const pack = AI_PACKS[key];
  return String(env[pack.priceEnv] || '').trim() || pack.defaultPriceId;
}

/** The pack that tops up this feature, or null (no pack sold for it yet). */
export function packForFeature(feature: AiFeature): AiPackKey | null {
  for (const key of AI_PACK_ORDER) {
    if (AI_PACKS[key].credits[feature]) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export type AllowanceBasis = 'billing' | 'anniversary' | 'calendar';
export type AllowancePeriod = {
  /** YYYY-MM-DD key for the counters. */
  periodStart: string;
  /** ISO instant the allowance resets. */
  periodEnd: string;
  basis: AllowanceBasis;
  /** 'trial' = free trial not paid yet (smaller allowance). Defaults to 'paid'. */
  tier?: AllowanceTier;
  /** Trial end (ISO) when tier is 'trial' and known. */
  trialEndsAt?: string | null;
};

export type AllowanceSubscription = {
  status?: string | null;
  stripeSubscriptionId?: string | null;
  currentPeriodEnd?: string | null;
  /** Signup / subscriptions row creation time (anniversary anchor without Stripe billing). */
  createdAt?: string | null;
  /** subscriptions.trial_ends_at */
  trialEndsAt?: string | null;
};

/**
 * 'trial' while the account is on a free trial it hasn't paid for yet: Stripe/app status
 * "trialing" (card trial or 6-month promo), or no status yet with a trial end in the
 * future (same rule as ensureTrialEndsAt in lib/billing.ts). Everything else is 'paid'
 * (active / past_due members, comped accounts).
 */
export function allowanceTier(sub: AllowanceSubscription | null | undefined, now: Date = new Date()): AllowanceTier {
  const status = String(sub?.status || '').toLowerCase();
  if (status === 'trialing') return 'trial';
  if (!status || status === 'none') {
    const end = sub?.trialEndsAt ? new Date(sub.trialEndsAt).getTime() : NaN;
    if (!Number.isNaN(end) && end > now.getTime()) return 'trial';
  }
  return 'paid';
}

const BILLING_STATUSES = new Set(['active', 'trialing', 'past_due']);

function daysInMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** anchor shifted by `months` (negative = earlier), clamping the day (Jan 31 − 1 mo = Dec 31, Mar 31 − 1 = Feb 28/29). */
export function addMonthsClamped(anchor: Date, months: number): Date {
  const y = anchor.getUTCFullYear();
  const m = anchor.getUTCMonth() + months;
  const ty = y + Math.floor(m / 12);
  const tm = ((m % 12) + 12) % 12;
  const day = Math.min(anchor.getUTCDate(), daysInMonthUtc(ty, tm));
  return new Date(
    Date.UTC(ty, tm, day, anchor.getUTCHours(), anchor.getUTCMinutes(), anchor.getUTCSeconds(), anchor.getUTCMilliseconds())
  );
}

function zonedParts(now: Date, timeZone: string): { y: number; m: number; d: number } {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

/** UTC instant of local midnight on y-m-d in `timeZone`. */
export function zonedMidnightUtc(y: number, m: number, d: number, timeZone: string = ALLOWANCE_TIME_ZONE): Date {
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
    return asUtc - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return new Date(t);
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function allowancePeriod(sub: AllowanceSubscription | null | undefined, now: Date = new Date()): AllowancePeriod {
  const tier = allowanceTier(sub, now);
  const base = allowanceWindow(sub, now);
  return tier === 'trial' ? { ...base, tier, trialEndsAt: sub?.trialEndsAt || null } : { ...base, tier };
}

function allowanceWindow(sub: AllowanceSubscription | null | undefined, now: Date): AllowancePeriod {
  const status = String(sub?.status || '').toLowerCase();
  const end = sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
  if (
    sub?.stripeSubscriptionId &&
    BILLING_STATUSES.has(status) &&
    end &&
    !Number.isNaN(end.getTime()) &&
    end.getTime() > now.getTime()
  ) {
    // Walk back from the renewal date one month at a time (13 covers yearly plans).
    for (let k = 1; k <= 13; k++) {
      const start = addMonthsClamped(end, -k);
      if (start.getTime() <= now.getTime()) {
        return { periodStart: isoDay(start), periodEnd: addMonthsClamped(end, -(k - 1)).toISOString(), basis: 'billing' };
      }
    }
  }
  const created = sub?.createdAt ? new Date(sub.createdAt) : null;
  if (created && !Number.isNaN(created.getTime()) && created.getTime() <= now.getTime()) {
    const approx =
      (now.getUTCFullYear() - created.getUTCFullYear()) * 12 + (now.getUTCMonth() - created.getUTCMonth());
    for (let k = Math.max(0, approx + 1); k >= 0; k--) {
      const start = addMonthsClamped(created, k);
      if (start.getTime() <= now.getTime()) {
        return { periodStart: isoDay(start), periodEnd: addMonthsClamped(created, k + 1).toISOString(), basis: 'anniversary' };
      }
    }
  }
  const { y, m } = zonedParts(now, ALLOWANCE_TIME_ZONE);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return {
    periodStart: `${y}-${String(m).padStart(2, '0')}-01`,
    periodEnd: zonedMidnightUtc(ny, nm, 1).toISOString(),
    basis: 'calendar',
  };
}

// ---------------------------------------------------------------------------
// Meter math + payloads
// ---------------------------------------------------------------------------

export type FeatureUsage = {
  feature: AiFeature;
  label: string;
  used: number;
  included: number;
  bonus: number;
  limit: number;
  remaining: number;
  percent: number;
  level: 0 | 80 | 100;
};

export function featureUsage(feature: AiFeature, used: number, bonus = 0, tier: AllowanceTier = 'paid'): FeatureUsage {
  const included = includedFor(feature, tier);
  const u = Math.max(0, Math.floor(Number(used) || 0));
  const b = Math.max(0, Math.floor(Number(bonus) || 0));
  const limit = included + b;
  const percent = limit > 0 ? Math.min(100, Math.round((u / limit) * 100)) : 100;
  const level: 0 | 80 | 100 = u >= limit ? 100 : percent >= WARN_PERCENT ? 80 : 0;
  return { feature, label: AI_ALLOWANCES[feature].label, used: u, included, bonus: b, limit, remaining: Math.max(0, limit - u), percent, level };
}

export function formatResetDate(periodEnd: string): string {
  const d = new Date(periodEnd);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: ALLOWANCE_TIME_ZONE, month: 'long', day: 'numeric' }).format(d);
}

export const AI_ALLOWANCE_REACHED = 'ai_allowance_reached';

export type AllowanceReachedPayload = {
  error: string;
  code: typeof AI_ALLOWANCE_REACHED;
  feature: AiFeature;
  label: string;
  used: number;
  limit: number;
  resetsAt: string;
  packKey: AiPackKey | null;
  tier: AllowanceTier;
  /** Paid-plan allowance for this feature (shown to trial users). */
  paidIncluded: number;
  trialEndsAt: string | null;
};

export function allowanceReachedPayload(input: {
  feature: AiFeature;
  used: number;
  limit: number;
  periodEnd: string;
  tier?: AllowanceTier;
  trialEndsAt?: string | null;
}): AllowanceReachedPayload {
  const { label, unit, included: paidIncluded } = AI_ALLOWANCES[input.feature];
  const reset = formatResetDate(input.periodEnd);
  const tier: AllowanceTier = input.tier === 'trial' ? 'trial' : 'paid';
  const trialNote =
    tier === 'trial' ? ` Your free trial includes a smaller AI allowance; the paid plan includes ${paidIncluded} a month.` : '';
  return {
    error: `You've used all ${input.limit} ${unit} included this month (${label}). Your allowance resets${reset ? ` on ${reset}` : ' next month'}, or you can add a top-up pack.${trialNote}`,
    code: AI_ALLOWANCE_REACHED,
    feature: input.feature,
    label,
    used: input.used,
    limit: input.limit,
    resetsAt: input.periodEnd,
    packKey: packForFeature(input.feature),
    tier,
    paidIncluded,
    trialEndsAt: tier === 'trial' ? input.trialEndsAt || null : null,
  };
}

/** API paths whose responses count against a monthly allowance (client watcher). */
export const METERED_API_PATHS = [
  '/api/ai-quote',
  '/api/photo-estimate',
  '/api/grok',
  '/api/receipts/scan',
  '/api/job-render',
  '/api/translate',
  '/api/receptionist',
] as const;

export function isMeteredApiPath(pathname: string): boolean {
  return METERED_API_PATHS.some((p) => pathname === p);
}
