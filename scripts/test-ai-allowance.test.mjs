// Run: npm run test:ai-allowance — monthly AI allowances (Phase 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const A = await jiti.import(path.join(root, 'lib/ai-allowance.ts'));
const S = await jiti.import(path.join(root, 'lib/ai-allowance-store.ts'));
const C = await jiti.import(path.join(root, 'lib/receptionist-caps.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

/** Minimal Supabase admin double: subscriptions row + rpc handlers. */
function fakeAdmin({ sub = null, rpc = {}, rows = [] } = {}) {
  const calls = [];
  const query = (table) => {
    const filters = {};
    const q = {
      select: () => q,
      eq: (k, v) => {
        filters[k] = v;
        return q;
      },
      maybeSingle: async () => ({ data: table === 'subscriptions' ? sub : rows[0] || null, error: null }),
      then: (resolve) => resolve({ data: rows.filter((r) => !filters.period_start || r.period_start === filters.period_start), error: null }),
    };
    return q;
  };
  return {
    calls,
    from: (t) => query(t),
    rpc: async (name, args) => {
      calls.push({ name, args });
      const h = rpc[name];
      return h ? h(args) : { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    },
  };
}

test('EA credit wallet: 1,000 paid / 400 trial, 1 credit = $0.008 worst case (Nathan, 2026-11-29 6:10 PM)', () => {
  assert.deepEqual({ ...A.AI_MONTHLY_CREDITS }, { paid: 1000, trial: 400 });
  assert.equal(A.CREDIT_USD, 0.008);
  assert.equal(A.monthlyCreditsFor('paid'), 1000);
  assert.equal(A.monthlyCreditsFor('trial'), 400);
  assert.ok(Math.abs(A.AI_MONTHLY_CREDITS.paid * A.CREDIT_USD - 8) < 1e-9, '1,000 credits ≈ $8 worst case');
  assert.equal(A.AI_CREDITS_KEY, 'ai_credits');
});

test('per-action credit costs cover worst-case xAI cost (never under-charged)', () => {
  const expected = {
    text_quote: [2, 2],
    live_quote: [35, 35],
    photo_estimate: [9, 13],
    photo_analyze: [5, 5],
    line_rewrite: [2, 2],
    receipt_scan: [3, 3],
    job_render: [5, 5],
    translation: [5, 9],
    receptionist_message: [3, 3],
  };
  for (const f of A.AI_FEATURE_ORDER) {
    const min = A.creditCost(f);
    const max = A.maxCreditCost(f);
    assert.deepEqual([f, min, max], [f, ...expected[f]]);
    assert.ok(max * A.CREDIT_USD + 1e-9 >= A.AI_ACTION_COSTS[f].worstCaseUsd, `${f} max credits cover worst case`);
  }
  assert.equal(A.creditCost('photo_estimate', { photos: 1 }), 9);
  assert.equal(A.creditCost('photo_estimate', { photos: 3 }), 11);
  assert.equal(A.creditCost('photo_estimate', { photos: 9 }), 13); // clamped to 5 photos
  assert.equal(A.creditCost('translation', { uiPack: true }), 9);
  // 1-photo worst case: (4,000 in × $2/M) + (9,500 out × $6/M) = $0.065 ≤ 9 credits ($0.072)
  assert.ok(9 * A.CREDIT_USD >= 4000 * 2e-6 + 9500 * 6e-6);
});

test('packs: proposed credit packs (no Stripe price yet → not purchasable), receptionist minutes keep the live price', () => {
  const p = A.AI_PACKS;
  assert.deepEqual(
    A.AI_PACK_ORDER.map((k) => [k, p[k].priceCents, p[k].credits]),
    [
      ['credits_500', 1199, { ai_credits: 500 }],
      ['credits_1500', 3499, { ai_credits: 1500 }],
      ['receptionist_50', 1999, { receptionist_minutes: 50 }],
    ]
  );
  // TODO placeholders until Nathan approves the Stripe products.
  assert.equal(A.packPriceId('credits_500', {}), '');
  assert.equal(A.packPriceId('credits_1500', {}), '');
  assert.equal(A.packPriceId('credits_500', { STRIPE_PRICE_ID_AI_CREDITS_500: ' price_x ' }), 'price_x');
  assert.equal(A.packPriceId('credits_1500', { STRIPE_PRICE_ID_AI_CREDITS_1500: 'price_y' }), 'price_y');
  assert.equal(A.packPriceId('receptionist_50', {}), 'price_1UhGTlAiPEmDowjcplVbZEEf');
  // The per-item packs created earlier are no longer sold by the code.
  for (const old of ['photo_25', 'estimate_40_10', 'render_25']) assert.equal(A.isAiPackKey(old), false);
  for (const id of ['price_1UhGTbAiPEmDowjcXcGsFQOx', 'price_1UhGTgAiPEmDowjcuz5ZDhSi', 'price_1UhGTjAiPEmDowjc81fFcEOz']) {
    assert.ok(!src('lib/ai-allowance.ts').includes(id), `${id} not wired`);
  }
  // ≥60% worst-case margin, also after Stripe's 2.9% + 30¢
  for (const k of A.AI_CREDIT_PACK_ORDER) {
    const cost = p[k].credits.ai_credits * A.CREDIT_USD;
    const net = (p[k].priceCents / 100) * (1 - 0.029) - 0.3;
    assert.ok(A.packWorstCaseMargin(k) >= 0.6, `${k} gross margin`);
    assert.ok(1 - cost / net >= 0.6, `${k} margin after Stripe fees`);
  }
});

test('period: 6-month promo / card-free trial → monthly from the signup date (anniversary)', () => {
  const promo = { status: 'trialing', stripeSubscriptionId: null, currentPeriodEnd: null, createdAt: '2026-11-28T17:41:55Z' };
  assert.deepEqual(A.allowancePeriod(promo, new Date('2026-11-29T12:00:00Z')), {
    periodStart: '2026-11-28',
    periodEnd: '2026-12-28T17:41:55.000Z',
    basis: 'anniversary',
    tier: 'trial',
    trialEndsAt: null,
    // Day 1 of the trial: first-week limit (Nathan, 2026-12-01 5:03 PM ET).
    included: 100,
    trialRampEndsAt: '2026-12-05T17:41:55.000Z',
  });
  assert.equal(A.allowancePeriod(promo, new Date('2027-03-01T00:00:00Z')).periodStart, '2027-02-28');
  assert.equal(A.allowancePeriod(promo, new Date('2026-12-28T17:41:54Z')).periodStart, '2026-11-28');
  assert.equal(A.allowancePeriod(promo, new Date('2026-12-28T17:41:56Z')).periodStart, '2026-12-28');
  const jan31 = { status: 'trialing', createdAt: '2027-01-31T10:00:00Z' };
  assert.equal(A.allowancePeriod(jan31, new Date('2027-03-05T00:00:00Z')).periodStart, '2027-02-28');
  assert.equal(A.allowancePeriod(jan31, new Date('2027-04-05T00:00:00Z')).periodStart, '2027-03-31');
});

test('period: no signup date or subscription → calendar month in New York', () => {
  // 03:00 UTC on Dec 1 is still Nov 30 in New York.
  const now = new Date('2026-12-01T03:00:00Z');
  const promo = A.allowancePeriod({ status: 'trialing', stripeSubscriptionId: null, currentPeriodEnd: '2027-05-30T00:00:00Z' }, now);
  assert.deepEqual(promo, { periodStart: '2026-11-01', periodEnd: '2026-12-01T05:00:00.000Z', basis: 'calendar', tier: 'trial', trialEndsAt: null, included: 400, trialRampEndsAt: null });
  assert.equal(A.allowancePeriod(null, new Date('2026-07-10T12:00:00Z')).periodEnd, '2026-08-01T04:00:00.000Z'); // EDT
  assert.equal(A.allowancePeriod(null, new Date('2026-12-15T12:00:00Z')).periodEnd, '2027-01-01T05:00:00.000Z');
});

test('period: Stripe subscription → monthly windows on the renewal day (monthly, yearly, short months)', () => {
  const monthly = A.allowancePeriod(
    { status: 'active', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-14T15:00:00Z' },
    new Date('2026-11-29T12:00:00Z')
  );
  assert.deepEqual(monthly, { periodStart: '2026-11-14', periodEnd: '2026-12-14T15:00:00.000Z', basis: 'billing', tier: 'paid' });
  const yearly = A.allowancePeriod(
    { status: 'active', stripeSubscriptionId: 'sub_2', currentPeriodEnd: '2027-06-14T15:00:00Z' },
    new Date('2026-11-29T12:00:00Z')
  );
  assert.deepEqual(yearly, { periodStart: '2026-11-14', periodEnd: '2026-12-14T15:00:00.000Z', basis: 'billing', tier: 'paid' });
  const clamp = A.allowancePeriod(
    { status: 'active', stripeSubscriptionId: 'sub_3', currentPeriodEnd: '2026-03-31T10:00:00Z' },
    new Date('2026-03-01T12:00:00Z')
  );
  assert.equal(clamp.periodStart, '2026-02-28');
  // Canceled / expired subscription falls back to the calendar month.
  assert.equal(
    A.allowancePeriod({ status: 'canceled', stripeSubscriptionId: 'sub_4', currentPeriodEnd: '2026-12-14T15:00:00Z' }, new Date('2026-11-29T12:00:00Z')).basis,
    'calendar'
  );
});

test('wallet math: bar shows % left, 80% used warns, empty at 0, packs add credits', () => {
  const full = A.creditWallet(0);
  assert.deepEqual([full.remaining, full.percentRemaining, full.level], [1000, 100, 0]);
  const partial = A.creditWallet(380);
  assert.deepEqual([partial.remaining, partial.percentRemaining, partial.percentUsed, partial.level], [620, 62, 38, 0]);
  assert.equal(A.creditWallet(799).level, 0);
  const warn = A.creditWallet(800);
  assert.deepEqual([warn.level, warn.percentUsed, warn.percentRemaining], [80, 80, 20]);
  const empty = A.creditWallet(1000);
  assert.deepEqual([empty.level, empty.remaining, empty.percentRemaining], [100, 0, 0]);
  const pack = A.creditWallet(1000, 500);
  assert.deepEqual([pack.limit, pack.remaining, pack.level], [1500, 500, 0]);
  const trial = A.creditWallet(100, 0, 'trial');
  assert.deepEqual([trial.included, trial.remaining, trial.percentRemaining], [400, 300, 75]);
});

test('out-of-credits payload is friendly', () => {
  const p = A.allowanceReachedPayload({ feature: 'photo_estimate', needed: 11, used: 1000, limit: 1000, periodEnd: '2026-12-14T15:00:00Z' });
  assert.equal(p.code, 'ai_credits_needed');
  assert.equal(p.remaining, 0);
  assert.match(p.error, /used all your EA credits/);
  assert.match(p.error, /reset on December 14/);
  const short = A.allowanceReachedPayload({ feature: 'photo_estimate', needed: 13, used: 990, limit: 1000, periodEnd: '2026-12-14T15:00:00Z' });
  assert.match(short.error, /You have 10 EA credits left and a photo estimate needs 13/);
});

test('kill switch: AI_MONTHLY_ALLOWANCES=off', () => {
  assert.equal(A.isAllowanceEnforced({}), true);
  assert.equal(A.isAllowanceEnforced({ AI_MONTHLY_ALLOWANCES: 'off' }), false);
});

test('reserve: enough credits → allowed, deducts the action cost from the ai_credits wallet', async () => {
  const admin = fakeAdmin({ rpc: { ai_usage_reserve: () => ({ data: [{ allowed: true, used: 3, bonus: 0 }], error: null }) } });
  const req = new Request('https://app.test/api/grok', { method: 'POST' });
  const res = await S.reserveAiAllowance(req, 'owner-1', 'line_rewrite', undefined, { admin, env: {}, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(res, null);
  assert.equal(S.hasAiReservation(req), true);
  const call = admin.calls.find((c) => c.name === 'ai_usage_reserve');
  assert.deepEqual(call.args, { p_user_id: 'owner-1', p_period_start: '2026-11-01', p_feature: 'ai_credits', p_included: 1000, p_count: 2 });
  const req2 = new Request('https://app.test/api/photo-estimate', { method: 'POST' });
  await S.reserveAiAllowance(req2, 'owner-1', 'photo_estimate', A.creditCost('photo_estimate', { photos: 4 }), { admin, env: {} });
  assert.equal(admin.calls.at(-1).args.p_count, 12);
});

test('reserve: not enough credits → 402 ai_credits_needed (nothing reserved)', async () => {
  const admin = fakeAdmin({
    sub: { status: 'active', stripe_subscription_id: 'sub_1', current_period_end: '2026-12-14T15:00:00Z' },
    rpc: { ai_usage_reserve: () => ({ data: [{ allowed: false, used: 995, bonus: 0 }], error: null }) },
  });
  const req = new Request('https://app.test/api/photo-estimate', { method: 'POST' });
  const res = await S.reserveAiAllowance(req, 'owner-1', 'photo_estimate', 13, { admin, env: {}, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.code, 'ai_credits_needed');
  assert.deepEqual([body.limit, body.remaining, body.needed], [1000, 5, 13]);
  assert.equal(body.resetsAt, '2026-12-14T15:00:00.000Z');
  assert.equal(S.hasAiReservation(req), false);
  assert.equal(admin.calls[0].args.p_period_start, '2026-11-14');
});

test('reserve: migration not applied / DB error → allowed (fail open, daily caps still apply)', async () => {
  const missing = fakeAdmin();
  const req = new Request('https://app.test/api/grok', { method: 'POST' });
  assert.equal(await S.reserveAiAllowance(req, 'o', 'line_rewrite', 1, { admin: missing, env: {} }), null);
  const broken = fakeAdmin({ rpc: { ai_usage_reserve: () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } });
  assert.equal(await S.reserveAiAllowance(req, 'o', 'line_rewrite', 1, { admin: broken, env: {} }), null);
  assert.equal(S.isMissingSchemaError({ code: 'PGRST202' }), true);
  assert.equal(S.isMissingSchemaError({ code: '42P01' }), true);
  assert.equal(S.isMissingSchemaError({ code: '57014', message: 'timeout' }), false);
  const off = fakeAdmin();
  await S.reserveAiAllowance(req, 'o', 'line_rewrite', 1, { admin: off, env: { AI_MONTHLY_ALLOWANCES: 'off' } });
  assert.equal(off.calls.length, 0);
});

test('withAiAllowanceRefund: failed AI response refunds; success and 402 do not', async () => {
  const refunded = [];
  const refund = async (r) => refunded.push(r.url);
  const ok = S.withAiAllowanceRefund(async () => new Response('{}', { status: 200 }), refund);
  const fail = S.withAiAllowanceRefund(async () => new Response('{}', { status: 502 }), refund);
  const boom = S.withAiAllowanceRefund(async () => {
    throw new Error('x');
  }, refund);
  await ok(new Request('https://a/ok'));
  await fail(new Request('https://a/fail'));
  await assert.rejects(() => boom(new Request('https://a/boom')));
  assert.deepEqual(refunded, ['https://a/fail', 'https://a/boom']);

  // The real refund only touches units this request reserved.
  const admin = fakeAdmin({
    rpc: {
      ai_usage_reserve: () => ({ data: [{ allowed: true, used: 1, bonus: 0 }], error: null }),
      ai_usage_refund: () => ({ data: 0, error: null }),
    },
  });
  const req = new Request('https://app.test/api/receipts/scan', { method: 'POST' });
  await S.reserveAiAllowance(req, 'owner-9', 'receipt_scan', undefined, { admin, env: {} });
  assert.equal(await S.refundAiAllowance(req, admin), 3);
  assert.equal(await S.refundAiAllowance(req, admin), 0);
  assert.equal(await S.refundAiAllowance(new Request('https://x/y'), admin), 0);
});

test('every metered route reserves the right feature and refunds on failure', () => {
  const routes = {
    'app/api/ai-quote/route.ts': ["'photo_analyze' : 'text_quote'"],
    'app/api/photo-estimate/route.ts': ["'photo_estimate'"],
    'app/api/grok/route.ts': ["'line_rewrite'"],
    'app/api/receipts/scan/route.ts': ["'receipt_scan'"],
    'app/api/job-render/route.ts': ["'job_render'"],
    'app/api/translate/route.ts': ["'translation'"],
    'app/api/receptionist/route.ts': ["'receptionist_message'"],
  };
  for (const [file, needles] of Object.entries(routes)) {
    const s = src(file);
    assert.match(s, /reserveAiAllowance\(/, file);
    for (const n of needles) assert.ok(s.includes(n), `${file} meters ${n}`);
    assert.match(s, /export const POST = withAiAllowanceRefund\(handlePost\);/, file);
    assert.doesNotMatch(s, /export async function POST/, file);
    // Daily abuse caps stay in place under the monthly allowance.
    assert.match(s, /reserveAiQuota\(/, `${file} keeps the daily cap`);
  }
  for (const p of A.METERED_API_PATHS) assert.ok(Object.keys(routes).some((f) => f.includes(p.replace('/api/', 'api/'))), p);
});

test('existing daily caps unchanged (300 AI / 30 renders / 500 translations)', () => {
  const s = src('lib/rate-limit.ts');
  assert.match(s, /AI_DAILY_LIMIT_PER_ACCOUNT', 300\)/);
  assert.match(s, /AI_RENDER_DAILY_LIMIT_PER_ACCOUNT', 30\)/);
  assert.match(s, /AI_TRANSLATE_DAILY_LIMIT_PER_ACCOUNT', 500\)/);
});

test('receptionist: 100 included minutes going forward, 250 kept for periods started before the cutover', () => {
  assert.equal(C.RECEPTIONIST_CAPS.monthlyAiMinutes, 100);
  assert.equal(C.RECEPTIONIST_CAPS.dailyAiMinutes, 30);
  assert.equal(C.includedAiMinutesForPeriod('2026-11-18', C.RECEPTIONIST_CAPS, {}), 250);
  assert.equal(C.includedAiMinutesForPeriod('2026-12-01', C.RECEPTIONIST_CAPS, {}), 100);
  assert.equal(C.includedAiMinutesForPeriod('2026-12-03', C.RECEPTIONIST_CAPS, { RECEPTIONIST_100_MIN_FROM: '2026-12-05' }), 250);
  assert.equal(C.includedAiMinutesForPeriod('2026-12-05', C.RECEPTIONIST_CAPS, { RECEPTIONIST_100_MIN_FROM: '2026-12-05' }), 100);
});

test('receptionist: per-period cap (incl. +50 packs) drives the AI decision and the alerts', () => {
  const u = (o) => ({ monthAiSeconds: 0, dayAiSeconds: 0, monthForwardSeconds: 0, monthSms: 0, ...o });
  // 100-minute period, 100 used → forward.
  assert.equal(C.decideInboundCall({ usage: u({ monthAiSeconds: 6000, monthAiMinutesCap: 100 }), callerAllowed: true, hasForwardNumber: true }).action, 'forward');
  // Same usage with a +50 pack → AI answers.
  assert.equal(C.decideInboundCall({ usage: u({ monthAiSeconds: 6000, monthAiMinutesCap: 150 }), callerAllowed: true, hasForwardNumber: true }).action, 'ai');
  // Legacy 250-minute period still answers at 200 minutes.
  assert.equal(C.decideInboundCall({ usage: u({ monthAiSeconds: 12000, monthAiMinutesCap: 250 }), callerAllowed: true, hasForwardNumber: true }).action, 'ai');
  assert.deepEqual(C.alertLevelsReached(80 * 60, C.RECEPTIONIST_CAPS, 100), [80]);
  assert.deepEqual(C.alertLevelsReached(80 * 60, C.RECEPTIONIST_CAPS, 150), []);
  assert.ok(src('lib/receptionist-usage.ts').includes('monthAiMinutesCap: includedAiMinutesForPeriod(p.periodStart) + bonusMinutes'));
});

test('UI: credit bar in the header and Billing, watcher mounted once, store apps never show prices or buy buttons', () => {
  const page = src('app/page.tsx');
  assert.match(page, /<AiAllowanceWatcher getAccessToken=\{getSessionAccessToken\}/);
  assert.match(page, /id="ai-usage"[\s\S]{0,120}<AiUsageCard/);
  assert.match(page, /<AiCreditBarLive getAccessToken=\{getSessionAccessToken\} onOpenUsage=\{openAiUsage\} \/>[\s\S]{0,120}logOut/);
  const ui = src('components/AiUsage.tsx');
  // Bar = % remaining
  assert.match(ui, /aria-valuenow=\{wallet\.percentRemaining\}/);
  assert.match(ui, /width: `\$\{wallet\.percentRemaining\}%`/);
  // Out-of-credits: Add credits only on the web for owners; native gets "Manage on the web".
  assert.match(ui, /\{!nativeApp && !isCrew && \(\s*<Button[\s\S]{0,300}Add credits/);
  assert.match(ui, /nativeApp \? \(\s*<ManageOnWeb \/>/);
  assert.match(ui, /Manage on the web/);
  // Billing card: packs only on the web for owners, and only when the price is configured.
  assert.match(ui, /\{nativeApp \? \(\s*<ManageOnWeb \/>\s*\) : usage\.isCrew \?/);
  assert.match(ui, /AI_PACK_PURCHASE_ENABLED && p\.purchasable !== false/);
  assert.match(ui, /Coming soon/);
  // One-time 80% heads-up per period
  assert.match(ui, /u\.wallet\.level >= 80 && u\.wallet\.level < 100/);
  assert.match(ui, /ea_ai_credits_warn_/);
  assert.doesNotMatch(ui, /6-month|14-day/);
  assert.match(ui, /does not end it/);
});

test('migration is additive only and server-only', () => {
  const sql = src('supabase/ai-monthly-allowances-2026-11.sql');
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|ALTER\s+TABLE\s+public\.(?!ai_))/i);
  assert.doesNotMatch(sql, /DELETE\s+FROM/i);
  for (const t of ['ai_usage_monthly', 'ai_pack_purchases']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t}`));
    assert.match(sql, new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`REVOKE ALL ON public\\.${t} FROM PUBLIC, anon, authenticated`));
  }
  for (const f of ['ai_usage_reserve', 'ai_usage_refund', 'ai_pack_grant']) {
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
  }
  assert.match(sql, /ON CONFLICT \(stripe_checkout_session_id\) DO NOTHING/);
});

test("What's included page matches the code (credits, tools, no per-item numbers, receptionist, packs)", () => {
  const raw = src('website/whats-included.html');
  const html = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.ok(html.includes(`${A.formatCredits(A.AI_MONTHLY_CREDITS.paid)} EA credits for AI each month`));
  assert.match(html, /Credits reset each billing month\./);
  for (const tool of ['LiDAR room scan', 'AI quotes', 'Photo estimates', 'Photo analysis', 'Line rewrites', 'Receipt scans', 'Job renders', 'Language translation', 'In-app receptionist messages']) {
    assert.ok(html.includes(tool), tool);
  }
  // "roughly 500 AI quotes or 75 photo estimates" comes from the cost table.
  const quotes = Math.floor(A.AI_MONTHLY_CREDITS.paid / A.creditCost('text_quote'));
  const photos = Math.floor(A.AI_MONTHLY_CREDITS.paid / A.maxCreditCost('photo_estimate'));
  assert.equal(quotes, 500);
  assert.equal(Math.floor(photos / 5) * 5, 75);
  const liveQuotes = Math.floor(A.AI_MONTHLY_CREDITS.paid / A.creditCost('live_quote'));
  assert.equal(liveQuotes, 28);
  assert.ok(html.includes(`roughly ${quotes} AI quotes, ${liveQuotes} AI quotes with live material prices, or ${Math.floor(photos / 5) * 5} photo estimates`));
  // No per-item numbers (old allowances) and no trial amounts.
  assert.doesNotMatch(html, /\b(60 text AI quotes|20 photo estimates|15 single-photo|25 line rewrites|10 receipt scans|10 job renders|50 translations|20 in-app)\b/i);
  assert.ok(!html.includes(`${A.AI_MONTHLY_CREDITS.trial} `), 'trial credits not published');
  assert.doesNotMatch(html, /6-month|14-day|2-month|demo pool|signup anniversary|allowance/i);
  // Credit packs: no prices until the Stripe prices exist; receptionist minutes keep theirs.
  assert.match(html, /Add more credits anytime/);
  for (const k of A.AI_CREDIT_PACK_ORDER) assert.ok(!html.includes(A.AI_PACKS[k].priceDisplay), `${k} price hidden until Stripe is set`);
  assert.match(html, new RegExp(`Receptionist minutes — \\${A.AI_PACKS.receptionist_50.priceDisplay}`));
  assert.match(html, /\+50 AI receptionist minutes/);
  assert.match(html, new RegExp(`${C.RECEPTIONIST_CAPS.monthlyAiMinutes} minutes/month \\(${C.RECEPTIONIST_CAPS.dailyAiMinutes}/day max\\)`));
  assert.match(html, /\$49\.99/);
});

test("What's included crew block matches the crew code (price, tabs, owner-only, AI sharing)", () => {
  const html = src('website/whats-included.html').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/&amp;/g, '&');
  const billing = src('lib/crew-billing.ts');
  const price = billing.match(/CREW_SEAT_AMOUNT_DISPLAY = '([^']+)'/)[1];
  assert.match(billing, /CREW_SEAT_AMOUNT_CENTS = 1499/);
  assert.match(src('app/api/crew/seat-checkout/route.ts'), /interval: 'month'/);
  assert.ok(html.includes(`Crew member — ${price}/month per crew member`));
  const tabs = src('lib/crew-tab-access.ts');
  for (const label of ['Dashboard', 'Estimates', 'Invoices', 'New Estimate', 'Reports', 'Calendar', 'Recurring', 'AI Receptionist']) {
    assert.match(tabs, new RegExp(`label: '${label}'`));
    assert.ok(html.includes(label), `crew tab ${label}`);
  }
  assert.match(html, /see pricing and whether they can see estimates & financials/);
  assert.match(html, /AI tools use your account's EA credits — crew members share them with you/);
  // Crew share the owner's allowance: every metered route meters the workspace OWNER id.
  for (const r of ['ai-quote', 'photo-estimate', 'grok', 'receipts/scan', 'job-render', 'translate', 'receptionist']) {
    assert.match(src(`app/api/${r}/route.ts`), /reserveAiAllowance\(\s*request,\s*(await workspaceOwnerId\(|[a-zA-Z.]*[oO]wner)/, `${r} meters the owner`);
  }
  assert.match(html, /Owner only: Company Profile, billing and subscriptions, adding AI credits, adding crew, and payment settings/);
  assert.match(src('app/api/crew/invite/route.ts'), /Crew accounts cannot invite other crew members/);
  assert.match(src('app/api/crew/seat-checkout/route.ts'), /Crew accounts cannot purchase crew seats/);
  assert.match(src('lib/crew-redaction.ts'), /'paymentSettings'/);
  assert.match(html, /keep access until the end of the month already paid/);
});

test('trial accounts (not paid yet) get the 400-credit wallet; paid get 1,000', () => {
  const now = new Date('2026-11-29T22:00:00Z');
  assert.equal(A.allowanceTier({ status: 'trialing', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-10T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'trialing', createdAt: '2026-10-01T00:00:00Z', trialEndsAt: '2027-04-01T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'none', trialEndsAt: '2026-12-05T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'none', trialEndsAt: '2026-11-01T00:00:00Z' }, now), 'paid');
  assert.equal(A.allowanceTier({ status: 'active', stripeSubscriptionId: 'sub_1' }, now), 'paid');
  assert.equal(A.allowanceTier({ status: 'past_due', stripeSubscriptionId: 'sub_1' }, now), 'paid');
  assert.equal(A.allowanceTier(null, now), 'paid');
  assert.ok(A.AI_MONTHLY_CREDITS.trial / A.AI_MONTHLY_CREDITS.paid === 0.4);
  const trialP = A.allowancePeriod({ status: 'trialing', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-10T15:00:00Z', trialEndsAt: '2026-12-10T15:00:00Z' }, now);
  assert.equal(trialP.tier, 'trial');
  assert.equal(trialP.periodEnd, '2026-12-10T15:00:00.000Z');
  const paidP = A.allowancePeriod({ status: 'active', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2027-01-10T15:00:00Z' }, new Date('2026-12-11T00:00:00Z'));
  assert.equal(paidP.tier, 'paid');
  assert.equal(paidP.periodStart, '2026-12-10');
});

test('trial out-of-credits payload tells them the paid plan has 1,000 a month', () => {
  const p = A.allowanceReachedPayload({ feature: 'photo_estimate', needed: 11, used: 400, limit: 400, periodEnd: '2026-12-13T15:00:00Z', tier: 'trial', trialEndsAt: '2026-12-13T15:00:00Z' });
  assert.deepEqual([p.tier, p.paidMonthly, p.trialEndsAt, p.limit], ['trial', 1000, '2026-12-13T15:00:00Z', 400]);
  const paid = A.allowanceReachedPayload({ feature: 'photo_estimate', needed: 11, used: 1000, limit: 1000, periodEnd: '2026-12-13T15:00:00Z' });
  assert.deepEqual([paid.tier, paid.trialEndsAt], ['paid', null]);
});

test('reserve passes the 400-credit trial wallet to the RPC for a trialing owner', async () => {
  const seen = [];
  const admin = fakeAdmin({
    sub: { status: 'trialing', stripe_subscription_id: null, current_period_end: null, created_at: '2026-11-13T15:00:00Z', trial_ends_at: '2027-05-13T15:00:00Z' },
    rpc: { ai_usage_reserve: (args) => { seen.push(args); return { data: [{ allowed: false, used: 395, bonus: 0 }], error: null }; } },
  });
  const res = await S.reserveAiAllowance(new Request('https://x/api/photo-estimate', { method: 'POST' }), 'owner-1', 'photo_estimate', 9, { admin, now: new Date('2026-11-29T22:00:00Z'), env: {} });
  assert.deepEqual([seen[0].p_included, seen[0].p_count, seen[0].p_feature], [400, 9, 'ai_credits']);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.deepEqual([body.tier, body.limit, body.remaining, body.paidMonthly], ['trial', 400, 5, 1000]);
});

test("AI tool names + one-line descriptions: same text in the app and on What's included", () => {
  const raw = src('website/whats-included.html');
  const unescape = (t) => t.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
  // LiDAR room scan is already on What's included (id=lidar-room-scan), listed separately
  // because it is a device feature, not an EA-credit AI action in AI_ACTION_COSTS.
  assert.match(raw, /id="lidar-room-scan"/);
  assert.match(raw, /<strong[^>]*>LiDAR room scan<\/strong>/);
  const aiList = raw.split('Use them on every AI tool:')[1] || '';
  const items = [...aiList.matchAll(/<li class="ai-tool"><strong[^>]*>([^<]+)<\/strong><span[^>]*>([^<]+)<\/span><\/li>/g)].map((m) => [unescape(m[1]), unescape(m[2])]);
  assert.deepEqual(items, A.AI_FEATURE_ORDER.map((f) => [A.AI_ACTION_COSTS[f].label, A.AI_ACTION_COSTS[f].description]));
  assert.equal(A.AI_ACTION_COSTS.translation.label, 'Language translation');
  for (const f of A.AI_FEATURE_ORDER) {
    const d = A.AI_ACTION_COSTS[f].description;
    assert.ok(d.length > 20 && d.length <= 110 && d.endsWith('.'), `${f} description is one short sentence`);
  }
  assert.match(src('components/AiUsage.tsx'), /\{AI_ACTION_COSTS\[f\]\.description\}/);
});

test('trial ramp: 100 EA credits for the first 7 days of a trial, then 400 (Nathan, 2026-12-01 5:03 PM ET)', async () => {
  assert.deepEqual({ ...A.AI_TRIAL_RAMP }, { days: 7, credits: 100 });
  const created = '2026-12-01T15:00:00Z';
  const sub = { status: 'trialing', stripeSubscriptionId: null, currentPeriodEnd: null, createdAt: created, trialEndsAt: '2027-05-30T15:00:00Z' };
  const day0 = A.allowancePeriod(sub, new Date('2026-12-01T15:00:00Z'));
  assert.deepEqual([day0.tier, day0.included, day0.trialRampEndsAt], ['trial', 100, '2026-12-08T15:00:00.000Z']);
  const day6 = A.allowancePeriod(sub, new Date('2026-12-08T14:59:59Z'));
  assert.equal(day6.included, 100);
  const day7 = A.allowancePeriod(sub, new Date('2026-12-08T15:00:00Z'));
  assert.deepEqual([day7.included, day7.trialRampEndsAt], [400, null]);
  // Same period (credits used in week one count toward the 400).
  assert.equal(day0.periodStart, day7.periodStart);
  // Card trial (Stripe trialing) ramps the same way.
  const card = A.allowancePeriod({ status: 'trialing', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-15T15:00:00Z', createdAt: created, trialEndsAt: '2026-12-15T15:00:00Z' }, new Date('2026-12-03T00:00:00Z'));
  assert.equal(card.included, 100);
  // Paid accounts never ramp; unknown trial start → full trial wallet.
  const paid = A.allowancePeriod({ status: 'active', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2027-01-01T00:00:00Z', createdAt: created }, new Date('2026-12-02T00:00:00Z'));
  assert.equal(paid.included, undefined);
  assert.equal(A.creditWallet(0, 0, paid.tier, paid.included).included, 1000);
  assert.equal(A.trialIncludedCredits({ status: 'trialing' }, new Date()).included, 400);

  // Wallet + RPC use the ramp amount; packs still add on top.
  const w = A.creditWallet(90, 0, 'trial', 100);
  assert.deepEqual([w.included, w.limit, w.remaining], [100, 100, 10]);
  assert.equal(A.creditWallet(90, 500, 'trial', 100).limit, 600);

  const seen = [];
  const admin = fakeAdmin({
    sub: { status: 'trialing', stripe_subscription_id: null, current_period_end: null, created_at: created, trial_ends_at: '2027-05-30T15:00:00Z' },
    rpc: { ai_usage_reserve: (args) => { seen.push(args); return { data: [{ allowed: false, used: 95, bonus: 0 }], error: null }; } },
  });
  const res = await S.reserveAiAllowance(new Request('https://x/api/photo-estimate', { method: 'POST' }), 'owner-1', 'photo_estimate', 11, { admin, now: new Date('2026-12-03T12:00:00Z'), env: {} });
  assert.equal(seen[0].p_included, 100);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.deepEqual([body.limit, body.remaining, body.trialRampEndsAt], [100, 5, '2026-12-08T15:00:00.000Z']);
  const empty = A.allowanceReachedPayload({ feature: 'photo_estimate', needed: 11, used: 100, limit: 100, periodEnd: '2026-12-31T15:00:00Z', tier: 'trial', trialRampEndsAt: '2026-12-08T15:00:00.000Z' });
  assert.match(empty.error, /first week/);
  assert.match(empty.error, /December 8/);
  assert.match(empty.error, /400 EA credits/);
  // After day 7 the reserve uses 400.
  seen.length = 0;
  await S.reserveAiAllowance(new Request('https://x/api/photo-estimate', { method: 'POST' }), 'owner-1', 'photo_estimate', 11, { admin, now: new Date('2026-12-09T12:00:00Z'), env: {} });
  assert.equal(seen[0].p_included, 400);

  const ui = src('components/AiUsage.tsx');
  assert.match(ui, /ai-usage-trial-ramp-note/);
  assert.match(ui, /ai-limit-trial-ramp-note/);
  assert.match(src('app/api/ai-usage/route.ts'), /trialRampEndsAt/);
  // Website never publishes trial amounts.
  assert.ok(!src('website/whats-included.html').includes('100 EA credits'));
});
