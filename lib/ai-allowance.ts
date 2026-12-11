/**
 * EA credits: one monthly AI credit wallet per workspace (replaces per-item limits).
 *
 * Nathan, 2026-11-29 6:10 PM ET: no per-item limits (they scare off sign-ups). Instead the
 * $29.99 plan includes 1,000 EA credits per billing month (about $8 of worst-case xAI
 * cost). Every AI action deducts a FIXED number of credits from the wallet; the app
 * shows a bar that depletes, warns once at 80% used, and asks the user to add credits
 * when it is empty. Crew draw from the owner's wallet.
 *
 * Why fixed per-action credits instead of actual tokens:
 *  - the credits have to be reserved BEFORE the xAI call (so an empty wallet stops the
 *    call and two tabs can't overspend); actual tokens are only known afterwards;
 *  - job renders are billed per image, not per token, and several routes have
 *    fallbacks / partial responses where usage fields are missing;
 *  - users see a predictable price per action ("a photo estimate is 9–13 credits");
 *  - each cost is rounded UP from the worst case at the route's own caps (max_tokens,
 *    max photos, low reasoning ≤1,500 tokens, 2,500 tokens per high-detail photo,
 *    $2/M input, $6/M output, $0.04 per render), so real spend stays at or below the
 *    credits charged. 1 credit = $0.008 of worst-case xAI cost.
 *
 * Pure rules only (no Supabase / Next imports) so the browser, the server and the tests
 * share them. Server metering lives in lib/ai-allowance-store.ts.
 *
 * Period choice (unchanged): paid Stripe subscription → monthly windows on the renewal
 * day; no Stripe subscription (card-free promo, comped) → monthly from the signup date;
 * neither → calendar month in America/New_York.
 *
 * Tiers: every free trial that hasn't paid yet (status "trialing": the card trials and
 * the card-free promo) gets the smaller trial wallet; paid (active / past_due) and comped
 * accounts get the full wallet. A card trial's last window ends on the trial end, so the
 * first paid month starts with a full 1,000. Trial amounts are shown in the app only.
 */

export const ALLOWANCE_TIME_ZONE = 'America/New_York';

export type AiFeature =
  | 'text_quote'
  | 'live_quote'
  | 'photo_estimate'
  | 'photo_analyze'
  | 'line_rewrite'
  | 'receipt_scan'
  | 'job_render'
  | 'translation'
  | 'receptionist_message';

/** Wallet row key in ai_usage_monthly.feature. */
export const AI_CREDITS_KEY = 'ai_credits';

/** Worst-case xAI dollars represented by one EA credit. */
export const CREDIT_USD = 0.008;

/** Monthly wallet size by tier. */
export const AI_MONTHLY_CREDITS = { paid: 1000, trial: 400 } as const;

export type AllowanceTier = 'paid' | 'trial';

/**
 * Trial ramp (Nathan approved 2026-12-01 5:03 PM ET): the first 7 days of a free trial get
 * 100 EA credits; from day 7 the trial wallet is the full 400 (same period, so credits
 * already used in week one count toward the 400). Day 0 = the account's subscriptions row
 * creation (signup / first login), the same anchor as the anniversary periods.
 * Limits damage from throwaway promo signups without hurting real trials.
 */
export const AI_TRIAL_RAMP = { days: 7, credits: 100 } as const;

export function monthlyCreditsFor(tier: AllowanceTier = 'paid'): number {
  return tier === 'trial' ? AI_MONTHLY_CREDITS.trial : AI_MONTHLY_CREDITS.paid;
}

export type AiActionCost = {
  label: string;
  /** One plain-English line: what the AI tool does for a contractor (app + What's included page). */
  description: string;
  /** Singular noun for one action ("photo estimate"). */
  noun: string;
  /** Credits per action (photo_estimate: base; see creditCost). */
  credits: number;
  /** photo_estimate only: extra credits per photo. */
  perPhoto?: number;
  /** translation only: credits for a whole UI language pack (up to 200 strings). */
  uiPackCredits?: number;
  /** Worst-case xAI $ per action at the route's caps (documentation + tests). */
  worstCaseUsd: number;
};

/**
 * EA credits for one AI Price Quote with live material prices (Nathan 2026-12-11 4:19 PM ET: 35).
 * The ONE place to change it: the server charge, the Profile toggle text, the button note,
 * What's included math and the tests all read it.
 */
export const LIVE_QUOTE_CREDIT_COST = 35;

/** Credit cost per AI action. Each is ≥ worstCaseUsd / CREDIT_USD (rounded up). */
export const AI_ACTION_COSTS: Record<AiFeature, AiActionCost> = {
  // extractor: ~1,100 in / 800 + 1,500 reasoning out
  text_quote: { label: 'AI quotes', description: 'Type the job in your own words and AI matches it to a built-in pricing template to create a priced line item.', noun: 'AI quote', credits: 2, worstCaseUsd: 0.0160 },
  // text_quote (2, charged up front) + the rest (33) reserved just before the live search, refunded if it fails / is skipped.
  // Search: ≤6 web_search calls ($0.03) + ~20,000 in ($0.04) + 1,500 out ($0.009) on grok-4.7 ≈ $0.079.
  live_quote: { label: 'AI quotes with live material prices', description: "Price an AI quote with live Home Depot and Lowe's material prices plus built-in regional labor pricing.", noun: 'AI quote with live material prices', credits: LIVE_QUOTE_CREDIT_COST, worstCaseUsd: 0.095 },
  // 1–5 photos: 8 + 1 per photo. 1 photo ≈ $0.065, 5 photos ≈ $0.085 (8,000-token output cap dominates)
  photo_estimate: { label: 'Photo estimates', description: 'Snap 1–5 job-site photos and get an itemized estimate you can review and send.', noun: 'photo estimate', credits: 8, perPhoto: 1, worstCaseUsd: 0.085 },
  // vision call (1 photo, 900 out) + extractor
  photo_analyze: { label: 'Photo analysis', description: 'Add one job photo to an AI quote and AI describes the work it sees before pricing it.', noun: 'photo analysis', credits: 5, worstCaseUsd: 0.036 },
  // ~700 in / 400 + 1,500 out
  line_rewrite: { label: 'Line rewrites', description: 'Turn rough notes on a line item into a clear, professional description your customer understands.', noun: 'line rewrite', credits: 2, worstCaseUsd: 0.0128 },
  // 1 receipt photo, 600 + 1,500 out
  receipt_scan: { label: 'Receipt scans', description: 'Snap a receipt and AI reads the vendor, date, and total for your expenses and tax-deductible receipts.', noun: 'receipt scan', credits: 3, worstCaseUsd: 0.0184 },
  // grok-imagine image edit, up to $0.04 per image
  job_render: { label: 'Job renders', description: 'Turn a before photo into a realistic "after" picture of the finished job to show your customer.', noun: 'job render', credits: 5, worstCaseUsd: 0.04 },
  // single text: 4,000 + 1,500 out ≈ $0.035; UI pack (200 strings): 8,000 + 1,500 out ≈ $0.065
  translation: { label: 'Language translation', description: 'Translate line-item descriptions into your customer\'s language, or switch the app to another language.', noun: 'language translation', credits: 5, uiPackCredits: 9, worstCaseUsd: 0.065 },
  // ~2,750 in / 800 + 1,500 out
  receptionist_message: { label: 'In-app receptionist messages', description: 'Practice a call with your AI receptionist in the app and get an AI summary of the conversation.', noun: 'receptionist message', credits: 3, worstCaseUsd: 0.0193 },
};

/**
 * Live material prices on AI Price Quote: LIVE_QUOTE_CREDIT_COST total =
 * the normal text quote (2, up front) + the rest reserved right before the search.
 * The reserved part is refunded when the search fails, finds nothing usable, or is skipped.
 */
export const LIVE_QUOTE_CREDITS = {
  total: LIVE_QUOTE_CREDIT_COST,
  upfront: AI_ACTION_COSTS.text_quote.credits,
  searchExtra: LIVE_QUOTE_CREDIT_COST - AI_ACTION_COSTS.text_quote.credits,
} as const;

export const AI_FEATURE_ORDER = Object.keys(AI_ACTION_COSTS) as AiFeature[];

export function isAiFeature(v: unknown): v is AiFeature {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(AI_ACTION_COSTS, v);
}

/** Credits one action costs. photos = photo count (photo_estimate); uiPack = whole UI language pack (translation). */
export function creditCost(feature: AiFeature, opts: { photos?: number; uiPack?: boolean } = {}): number {
  const c = AI_ACTION_COSTS[feature];
  if (feature === 'photo_estimate') {
    const n = Math.min(5, Math.max(1, Math.floor(Number(opts.photos) || 1)));
    return c.credits + (c.perPhoto || 0) * n;
  }
  if (feature === 'translation' && opts.uiPack) return c.uiPackCredits || c.credits;
  return c.credits;
}

/** Highest credit cost of an action (used for "about N per 1,000" and the cost table). */
export function maxCreditCost(feature: AiFeature): number {
  return Math.max(creditCost(feature, { photos: 5, uiPack: true }), creditCost(feature));
}

/** Usage at or above this percent USED shows the one-time warning. */
export const WARN_PERCENT = 80;

/** Kill switch: AI_MONTHLY_ALLOWANCES=off disables credit metering (daily caps stay). */
export function isAllowanceEnforced(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.AI_MONTHLY_ALLOWANCES || '').trim().toLowerCase() !== 'off';
}

// ---------------------------------------------------------------------------
// One-time packs (web only, Stripe Checkout mode "payment")
// ---------------------------------------------------------------------------

export type AiPackKey = 'credits_500' | 'credits_1500' | 'receptionist_50';
export type PackCreditKey = typeof AI_CREDITS_KEY | 'receptionist_minutes';

export type AiPack = {
  key: AiPackKey;
  name: string;
  short: string;
  priceCents: number;
  priceDisplay: string;
  credits: Partial<Record<PackCreditKey, number>>;
  priceEnv: string;
  /** '' = no Stripe price yet → checkout disabled ("coming soon"). */
  defaultPriceId: string;
  /** Only for accounts with the AI Phone Receptionist add-on. */
  requiresReceptionistAddon?: boolean;
};

/**
 * Credit packs: PROPOSED prices (≥60% margin on worst-case xAI cost, after Stripe fees).
 * TODO(Nathan approval): create the two Stripe one-time prices, then set
 * STRIPE_PRICE_ID_AI_CREDITS_500 / STRIPE_PRICE_ID_AI_CREDITS_1500 in Vercel (or fill
 * defaultPriceId here). Until then checkout for them is disabled and the app says
 * "Coming soon". The receptionist minutes pack uses the live price created 2026-11-29.
 * The four per-item packs created 2026-11-29 (photo_25, estimate_40_10, render_25) are
 * no longer used by the code; archiving them waits for Nathan.
 */
export const AI_PACKS: Record<AiPackKey, AiPack> = {
  credits_500: {
    key: 'credits_500',
    name: 'EstimateAce AI Credits (+500)',
    short: '+500 EA credits',
    priceCents: 1199,
    priceDisplay: '$11.99',
    credits: { ai_credits: 500 },
    priceEnv: 'STRIPE_PRICE_ID_AI_CREDITS_500',
    defaultPriceId: '', // TODO: live price id after Nathan approves
  },
  credits_1500: {
    key: 'credits_1500',
    name: 'EstimateAce AI Credits (+1,500)',
    short: '+1,500 EA credits',
    priceCents: 3499,
    priceDisplay: '$34.99',
    credits: { ai_credits: 1500 },
    priceEnv: 'STRIPE_PRICE_ID_AI_CREDITS_1500',
    defaultPriceId: '', // TODO: live price id after Nathan approves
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

export const AI_PACK_ORDER: AiPackKey[] = ['credits_500', 'credits_1500', 'receptionist_50'];
export const AI_CREDIT_PACK_ORDER: AiPackKey[] = ['credits_500', 'credits_1500'];

export function isAiPackKey(v: unknown): v is AiPackKey {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(AI_PACKS, v);
}

/** Stripe price id for a pack ('' when not configured yet → not purchasable). */
export function packPriceId(key: AiPackKey, env: Record<string, string | undefined> = process.env): string {
  const pack = AI_PACKS[key];
  return String(env[pack.priceEnv] || '').trim() || pack.defaultPriceId;
}

/** Worst-case gross margin of a credit pack (0–1). */
export function packWorstCaseMargin(key: AiPackKey): number | null {
  const credits = AI_PACKS[key].credits.ai_credits;
  if (!credits) return null;
  return 1 - (credits * CREDIT_USD * 100) / AI_PACKS[key].priceCents;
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
  /** Credits included this period (trial: 100 in the first 7 days, then 400). */
  included?: number;
  /** Trial only: when the first-week 100-credit limit ends (ISO), null when not in the ramp. */
  trialRampEndsAt?: string | null;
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

/**
 * Trial wallet size right now: AI_TRIAL_RAMP.credits until AI_TRIAL_RAMP.days after the
 * trial started (createdAt), then AI_MONTHLY_CREDITS.trial. Unknown start → full trial wallet.
 */
export function trialIncludedCredits(
  sub: AllowanceSubscription | null | undefined,
  now: Date = new Date()
): { included: number; rampEndsAt: string | null } {
  const start = sub?.createdAt ? new Date(sub.createdAt).getTime() : NaN;
  if (Number.isFinite(start) && start <= now.getTime()) {
    const rampEnd = start + AI_TRIAL_RAMP.days * 24 * 60 * 60 * 1000;
    if (now.getTime() < rampEnd) {
      return { included: AI_TRIAL_RAMP.credits, rampEndsAt: new Date(rampEnd).toISOString() };
    }
  }
  return { included: AI_MONTHLY_CREDITS.trial, rampEndsAt: null };
}

export function allowancePeriod(sub: AllowanceSubscription | null | undefined, now: Date = new Date()): AllowancePeriod {
  const tier = allowanceTier(sub, now);
  const base = allowanceWindow(sub, now);
  if (tier === 'trial') {
    const ramp = trialIncludedCredits(sub, now);
    return {
      ...base,
      tier,
      trialEndsAt: sub?.trialEndsAt || null,
      included: ramp.included,
      trialRampEndsAt: ramp.rampEndsAt,
    };
  }
  return { ...base, tier };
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
// Wallet math + payloads
// ---------------------------------------------------------------------------

export type CreditWallet = {
  /** Credits used this period. */
  used: number;
  /** Monthly credits for the tier. */
  included: number;
  /** Credits added by packs this period. */
  bonus: number;
  /** included + bonus */
  limit: number;
  remaining: number;
  /** 0–100, used / limit */
  percentUsed: number;
  /** 0–100, what the bar shows (remaining / limit) */
  percentRemaining: number;
  /** 0 normal, 80 = warning (≥80% used), 100 = empty */
  level: 0 | 80 | 100;
  tier: AllowanceTier;
};

export function creditWallet(
  used: number,
  bonus = 0,
  tier: AllowanceTier = 'paid',
  /** Period's included credits (trial ramp); defaults to the tier's monthly credits. */
  includedOverride?: number | null
): CreditWallet {
  const included =
    includedOverride != null && Number.isFinite(Number(includedOverride)) && Number(includedOverride) >= 0
      ? Math.floor(Number(includedOverride))
      : monthlyCreditsFor(tier);
  const u = Math.max(0, Math.floor(Number(used) || 0));
  const b = Math.max(0, Math.floor(Number(bonus) || 0));
  const limit = included + b;
  const remaining = Math.max(0, limit - u);
  const percentUsed = limit > 0 ? Math.min(100, Math.round((Math.min(u, limit) / limit) * 100)) : 100;
  const percentRemaining = limit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))) : 0;
  const level: 0 | 80 | 100 = remaining <= 0 ? 100 : (u / Math.max(1, limit)) * 100 >= WARN_PERCENT ? 80 : 0;
  return { used: u, included, bonus: b, limit, remaining, percentUsed, percentRemaining, level, tier };
}

export function formatResetDate(periodEnd: string): string {
  const d = new Date(periodEnd);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: ALLOWANCE_TIME_ZONE, month: 'long', day: 'numeric' }).format(d);
}

export function formatCredits(n: number): string {
  return Math.max(0, Math.floor(n)).toLocaleString('en-US');
}

export const AI_ALLOWANCE_REACHED = 'ai_credits_needed';

export type AllowanceReachedPayload = {
  error: string;
  code: typeof AI_ALLOWANCE_REACHED;
  feature: AiFeature;
  label: string;
  /** Credits this action needed. */
  needed: number;
  remaining: number;
  used: number;
  limit: number;
  resetsAt: string;
  tier: AllowanceTier;
  /** Monthly credits on the paid plan (shown to trial users). */
  paidMonthly: number;
  trialEndsAt: string | null;
  /** Trial first-week limit: when the wallet goes up to the full trial amount (ISO). */
  trialRampEndsAt: string | null;
};

export function allowanceReachedPayload(input: {
  feature: AiFeature;
  needed: number;
  used: number;
  limit: number;
  periodEnd: string;
  tier?: AllowanceTier;
  trialEndsAt?: string | null;
  trialRampEndsAt?: string | null;
}): AllowanceReachedPayload {
  const { label, noun } = AI_ACTION_COSTS[input.feature];
  const reset = formatResetDate(input.periodEnd);
  const tier: AllowanceTier = input.tier === 'trial' ? 'trial' : 'paid';
  const remaining = Math.max(0, input.limit - input.used);
  const rampEnd = tier === 'trial' && input.trialRampEndsAt ? formatResetDate(input.trialRampEndsAt) : '';
  const what = remaining > 0
    ? `You have ${formatCredits(remaining)} EA credits left and a ${noun} needs ${input.needed}.`
    : rampEnd
      ? `You've used the ${formatCredits(AI_TRIAL_RAMP.credits)} EA credits included in your first week.`
      : "You've used all your EA credits for this month.";
  const next = rampEnd
    ? `Add credits to keep going, or wait until ${rampEnd}, when your free trial balance goes up to ${formatCredits(AI_MONTHLY_CREDITS.trial)} EA credits.`
    : `Add credits to keep going, or wait until they reset${reset ? ` on ${reset}` : ' next month'}.`;
  return {
    error: `${what} ${next}`,
    code: AI_ALLOWANCE_REACHED,
    feature: input.feature,
    label,
    needed: input.needed,
    remaining,
    used: input.used,
    limit: input.limit,
    resetsAt: input.periodEnd,
    tier,
    paidMonthly: AI_MONTHLY_CREDITS.paid,
    trialEndsAt: tier === 'trial' ? input.trialEndsAt || null : null,
    trialRampEndsAt: tier === 'trial' ? input.trialRampEndsAt || null : null,
  };
}

/** API paths whose responses spend EA credits (client watcher). */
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
