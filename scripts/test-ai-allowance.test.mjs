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

test('approved monthly allowances (Nathan, 2026-11-29)', () => {
  const inc = Object.fromEntries(Object.entries(A.AI_ALLOWANCES).map(([k, v]) => [k, v.included]));
  assert.deepEqual(inc, {
    text_quote: 60,
    photo_estimate: 20,
    photo_analyze: 15,
    line_rewrite: 25,
    receipt_scan: 10,
    job_render: 10,
    translation: 50,
    receptionist_message: 20,
  });
});

test('one-time packs: approved prices, credits and live Stripe price ids (env override wins)', () => {
  const p = A.AI_PACKS;
  assert.deepEqual(
    A.AI_PACK_ORDER.map((k) => [k, p[k].priceCents, p[k].credits]),
    [
      ['photo_25', 799, { photo_estimate: 25 }],
      ['estimate_40_10', 999, { text_quote: 40, photo_analyze: 10 }],
      ['render_25', 499, { job_render: 25 }],
      ['receptionist_50', 1999, { receptionist_minutes: 50 }],
    ]
  );
  assert.equal(A.packPriceId('photo_25', {}), 'price_1UhGTbAiPEmDowjcXcGsFQOx');
  assert.equal(A.packPriceId('estimate_40_10', {}), 'price_1UhGTgAiPEmDowjcuz5ZDhSi');
  assert.equal(A.packPriceId('render_25', {}), 'price_1UhGTjAiPEmDowjc81fFcEOz');
  assert.equal(A.packPriceId('receptionist_50', {}), 'price_1UhGTlAiPEmDowjcplVbZEEf');
  assert.equal(A.packPriceId('render_25', { STRIPE_PRICE_ID_AI_PACK_RENDER_25: ' price_test ' }), 'price_test');
  assert.equal(A.packForFeature('photo_estimate'), 'photo_25');
  assert.equal(A.packForFeature('photo_analyze'), 'estimate_40_10');
  assert.equal(A.packForFeature('text_quote'), 'estimate_40_10');
  assert.equal(A.packForFeature('job_render'), 'render_25');
  assert.equal(A.packForFeature('translation'), null);
  assert.ok(p.receptionist_50.requiresReceptionistAddon);
});

test('period: 6-month promo / card-free trial → monthly from the signup date (anniversary)', () => {
  const promo = { status: 'trialing', stripeSubscriptionId: null, currentPeriodEnd: null, createdAt: '2026-11-28T17:41:55Z' };
  assert.deepEqual(A.allowancePeriod(promo, new Date('2026-11-29T12:00:00Z')), {
    periodStart: '2026-11-28',
    periodEnd: '2026-12-28T17:41:55.000Z',
    basis: 'anniversary',
    tier: 'trial',
    trialEndsAt: null,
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
  assert.deepEqual(promo, { periodStart: '2026-11-01', periodEnd: '2026-12-01T05:00:00.000Z', basis: 'calendar', tier: 'trial', trialEndsAt: null });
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

test('meter math: 80% warning and 100% limit, packs raise the limit', () => {
  assert.equal(A.featureUsage('photo_estimate', 15).level, 0);
  const warn = A.featureUsage('photo_estimate', 16);
  assert.equal(warn.level, 80);
  assert.equal(warn.percent, 80);
  assert.equal(A.featureUsage('photo_estimate', 20).level, 100);
  const withPack = A.featureUsage('photo_estimate', 20, 25);
  assert.deepEqual([withPack.limit, withPack.remaining, withPack.level], [45, 25, 0]);
});

test('limit payload is friendly and points at the right pack', () => {
  const p = A.allowanceReachedPayload({ feature: 'photo_estimate', used: 20, limit: 20, periodEnd: '2026-12-14T15:00:00Z' });
  assert.equal(p.code, 'ai_allowance_reached');
  assert.equal(p.packKey, 'photo_25');
  assert.match(p.error, /all 20 estimates included this month/);
  assert.match(p.error, /resets on December 14/);
});

test('kill switch: AI_MONTHLY_ALLOWANCES=off', () => {
  assert.equal(A.isAllowanceEnforced({}), true);
  assert.equal(A.isAllowanceEnforced({ AI_MONTHLY_ALLOWANCES: 'off' }), false);
});

test('reserve: under the allowance → allowed and remembered for refund', async () => {
  const admin = fakeAdmin({ rpc: { ai_usage_reserve: () => ({ data: [{ allowed: true, used: 3, bonus: 0 }], error: null }) } });
  const req = new Request('https://app.test/api/grok', { method: 'POST' });
  const res = await S.reserveAiAllowance(req, 'owner-1', 'line_rewrite', 1, { admin, env: {}, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(res, null);
  assert.equal(S.hasAiReservation(req), true);
  const call = admin.calls.find((c) => c.name === 'ai_usage_reserve');
  assert.deepEqual(call.args, { p_user_id: 'owner-1', p_period_start: '2026-11-01', p_feature: 'line_rewrite', p_included: 25, p_count: 1 });
});

test('reserve: allowance used up → 402 ai_allowance_reached (nothing reserved)', async () => {
  const admin = fakeAdmin({
    sub: { status: 'active', stripe_subscription_id: 'sub_1', current_period_end: '2026-12-14T15:00:00Z' },
    rpc: { ai_usage_reserve: () => ({ data: [{ allowed: false, used: 20, bonus: 0 }], error: null }) },
  });
  const req = new Request('https://app.test/api/photo-estimate', { method: 'POST' });
  const res = await S.reserveAiAllowance(req, 'owner-1', 'photo_estimate', 1, { admin, env: {}, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.code, 'ai_allowance_reached');
  assert.equal(body.limit, 20);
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
  await S.reserveAiAllowance(req, 'owner-9', 'receipt_scan', 1, { admin, env: {} });
  assert.equal(await S.refundAiAllowance(req, admin), 1);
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

test('UI: meter in Billing, watcher mounted once, store apps never show prices or buy buttons', () => {
  const page = src('app/page.tsx');
  assert.match(page, /<AiAllowanceWatcher getAccessToken=\{getSessionAccessToken\}/);
  assert.match(page, /id="ai-usage"[\s\S]{0,120}<AiUsageCard/);
  const ui = src('components/AiUsage.tsx');
  // Limit dialog: Buy more only when not native; native gets "Manage on the web".
  assert.match(ui, /\{!nativeApp && \(\s*<Button[\s\S]{0,400}Buy more/);
  assert.match(ui, /nativeApp \? \(\s*<ManageOnWeb \/>/);
  assert.match(ui, /Manage on the web/);
  // Meter: packs only on the web for owners.
  assert.match(ui, /const canBuy = AI_PACK_PURCHASE_ENABLED && !nativeApp && !usage\.isCrew/);
  assert.match(ui, /pack during your free trial does not end it/);
  assert.doesNotMatch(ui, /6-month|14-day/);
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

test("What's included page matches the code (allowances, receptionist minutes, pack prices)", () => {
  const html = src('website/whats-included.html').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const [, v] of Object.entries(A.AI_ALLOWANCES)) {
    assert.ok(html.toLowerCase().includes(`${v.included} ${v.label.toLowerCase()}`), `page lists ${v.included} ${v.label}`);
  }
  assert.match(html, new RegExp(`${C.RECEPTIONIST_CAPS.monthlyAiMinutes} minutes/month \\(${C.RECEPTIONIST_CAPS.dailyAiMinutes}/day max\\)`));
  for (const k of A.AI_PACK_ORDER) assert.ok(html.includes(A.AI_PACKS[k].priceDisplay.replace('$', '$')), `${k} price`);
  assert.match(html, /\+25 photo estimates/);
  assert.match(html, /\+40 text AI quotes and \+10 single-photo analyzes/);
  assert.match(html, /\+25 job renders/);
  assert.match(html, /\+50 AI receptionist minutes/);
  assert.match(html, /Allowances reset each billing month\./);
  // Trial allowances are in-app only: the page must not name trial lengths or trial numbers.
  assert.doesNotMatch(html, /6-month|14-day|2-month|demo pool|signup anniversary/i);
  for (const f of A.AI_FEATURE_ORDER) {
    const n = A.AI_TRIAL_ALLOWANCES[f];
    assert.ok(!html.toLowerCase().includes(`${n} ${A.AI_ALLOWANCES[f].label.toLowerCase()}`), `trial number for ${f} not published`);
  }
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
  assert.match(html, /crew members share them with you/);
  // Crew share the owner's allowance: every metered route meters the workspace OWNER id.
  for (const r of ['ai-quote', 'photo-estimate', 'grok', 'receipts/scan', 'job-render', 'translate', 'receptionist']) {
    assert.match(src(`app/api/${r}/route.ts`), /reserveAiAllowance\(\s*request,\s*(await workspaceOwnerId\(|[a-zA-Z.]*[oO]wner)/, `${r} meters the owner`);
  }
  assert.match(html, /Owner only: Company Profile, billing and subscriptions, top-up packs, adding crew, and payment settings/);
  assert.match(src('app/api/crew/invite/route.ts'), /Crew accounts cannot invite other crew members/);
  assert.match(src('app/api/crew/seat-checkout/route.ts'), /Crew accounts cannot purchase crew seats/);
  assert.match(src('lib/crew-redaction.ts'), /'paymentSettings'/);
  assert.match(html, /keep access until the end of the month already paid/);
});

test('trial accounts (not paid yet) get the smaller trial allowance; paid get full', () => {
  const now = new Date('2026-11-29T22:00:00Z');
  for (const f of A.AI_FEATURE_ORDER) {
    const paid = A.AI_ALLOWANCES[f].included;
    const trial = A.AI_TRIAL_ALLOWANCES[f];
    assert.ok(trial > 0 && trial < paid, `${f} trial ${trial} < paid ${paid}`);
    assert.ok(trial >= Math.floor(paid / 3) && trial <= Math.ceil(paid / 2), `${f} trial is a third to half of paid`);
    assert.equal(A.featureUsage(f, 0, 0, 'trial').included, trial);
    assert.equal(A.featureUsage(f, 0, 0, 'paid').included, paid);
    assert.equal(A.featureUsage(f, 0).included, paid);
  }
  // Card trial (Stripe trialing) and card-free promo (trialing, no Stripe sub) → trial
  assert.equal(A.allowanceTier({ status: 'trialing', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-10T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'trialing', createdAt: '2026-10-01T00:00:00Z', trialEndsAt: '2027-04-01T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'none', trialEndsAt: '2026-12-05T00:00:00Z' }, now), 'trial');
  assert.equal(A.allowanceTier({ status: 'none', trialEndsAt: '2026-11-01T00:00:00Z' }, now), 'paid');
  assert.equal(A.allowanceTier({ status: 'active', stripeSubscriptionId: 'sub_1' }, now), 'paid');
  assert.equal(A.allowanceTier({ status: 'past_due', stripeSubscriptionId: 'sub_1' }, now), 'paid');
  assert.equal(A.allowanceTier(null, now), 'paid');
  // Card trial window ends on the trial end → first paid month is a fresh window.
  const trialP = A.allowancePeriod({ status: 'trialing', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2026-12-10T15:00:00Z', trialEndsAt: '2026-12-10T15:00:00Z' }, now);
  assert.equal(trialP.tier, 'trial');
  assert.equal(trialP.periodEnd, '2026-12-10T15:00:00.000Z');
  assert.equal(trialP.trialEndsAt, '2026-12-10T15:00:00Z');
  const paidP = A.allowancePeriod({ status: 'active', stripeSubscriptionId: 'sub_1', currentPeriodEnd: '2027-01-10T15:00:00Z' }, new Date('2026-12-11T00:00:00Z'));
  assert.equal(paidP.tier, 'paid');
  assert.equal(paidP.periodStart, '2026-12-10');
  assert.notEqual(paidP.periodStart, trialP.periodStart);
});

test('trial limit payload explains the smaller trial allowance and keeps the pack', () => {
  const p = A.allowanceReachedPayload({ feature: 'photo_estimate', used: 8, limit: 8, periodEnd: '2026-12-13T15:00:00Z', tier: 'trial', trialEndsAt: '2026-12-13T15:00:00Z' });
  assert.equal(p.tier, 'trial');
  assert.equal(p.paidIncluded, 20);
  assert.equal(p.trialEndsAt, '2026-12-13T15:00:00Z');
  assert.equal(p.packKey, 'photo_25');
  assert.match(p.error, /free trial includes a smaller AI allowance; the paid plan includes 20 a month/);
  const paid = A.allowanceReachedPayload({ feature: 'photo_estimate', used: 20, limit: 20, periodEnd: '2026-12-13T15:00:00Z' });
  assert.equal(paid.tier, 'paid');
  assert.equal(paid.trialEndsAt, null);
  assert.doesNotMatch(paid.error, /trial/);
});

test('reserve passes the trial allowance to the RPC for a trialing owner', async () => {
  const seen = [];
  const admin = fakeAdmin({
    sub: { status: 'trialing', stripe_subscription_id: null, current_period_end: null, created_at: '2026-11-13T15:00:00Z', trial_ends_at: '2027-05-13T15:00:00Z' },
    rpc: { ai_usage_reserve: (args) => { seen.push(args); return { data: [{ allowed: false, used: 8, bonus: 0 }], error: null }; } },
  });
  const res = await S.reserveAiAllowance(new Request('https://x/api/photo-estimate', { method: 'POST' }), 'owner-1', 'photo_estimate', 1, { admin, now: new Date('2026-11-29T22:00:00Z'), env: {} });
  assert.equal(seen[0].p_included, 8);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.tier, 'trial');
  assert.equal(body.limit, 8);
  assert.equal(body.paidIncluded, 20);
});
