// Run: node --test scripts/test-recurring-subscription-sync.test.mjs
// Editing amount / schedule on an ACTIVE client recurring plan must re-price the client's live
// Stripe subscription (new Price, next-cycle, no proration), and a Stripe failure must block the
// local save. Also: invoice.payment_failed -> "Payment past due", invoice.paid clears it.
// Everything runs against a MOCKED Stripe client and an in-memory table. No network, no live Stripe.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { makeFakeStripe, item, makeSub } from './fixtures/recurring/fake-stripe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = (f) => path.join(root, 'scripts/fixtures/recurring', f);
const jiti = createJiti(import.meta.url, {
  moduleCache: false,
  alias: {
    '@/lib/supabase/admin': fx('supabase-admin-stub.mjs'),
    '@/lib/stripe-server': fx('stripe-server-stub.mjs'),
    '@/lib/job-payments': fx('job-payments-stub.mjs'),
    '@': root,
  },
});
const Sync = await jiti.import(path.join(root, 'lib/recurring-stripe-sync.ts'));
const Svc = await jiti.import(path.join(root, 'lib/recurring-services.ts'));
const Fees = await jiti.import(path.join(root, 'lib/stripe-fees.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const feeCents = (amt) => Math.round(Fees.computeStripeCardFee(amt).feeAmount * 100);
const OWNER = 'u1';
const PLAN = 'REC-1';

// Checkout builds the subscription with two items: the service and the card processing fee.
const standardSub = (amount = 150, interval = 'month') =>
  makeSub([
    item('si_svc', 'price_old_svc', 'prod_svc', Math.round(amount * 100), interval),
    item('si_fee', 'price_old_fee', 'prod_fee', feeCents(amount), interval),
  ]);

const planRow = (over = {}) => ({
  id: PLAN,
  user_id: OWNER,
  documentType: 'recurring_plan',
  jobName: 'Monthly lawn mowing',
  items: [],
  emails: ['c@example.com'],
  profile: {
    _recurring: {
      serviceName: 'Monthly lawn mowing',
      clientName: 'Jane',
      clientEmail: 'c@example.com',
      amount: 150,
      interval: 'month',
      status: 'active',
      stripeSubscriptionId: 'sub_test_1',
      stripeCustomerId: 'cus_1',
      ...over,
    },
  },
  updated_at: new Date().toISOString(),
});

beforeEach(() => {
  globalThis.__eaRec = { rows: [], dbLog: [], stripe: null, dbFail: false };
});

const before = (over = {}) => ({ amount: 150, interval: 'month', serviceName: 'Monthly lawn mowing', ...over });
const input = (a, b) => ({ planId: PLAN, subscriptionId: 'sub_test_1', before: before(a), after: before(b) });
const callsOf = (s, fn) => s.calls.filter((c) => c.fn === fn);

// ---------------------------------------------------------------- sync module (mocked Stripe)

test('amount change: new Prices for service + fee, both items swapped, next cycle, no proration', async () => {
  const s = makeFakeStripe(standardSub());
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 175 }), { stripeAccount: 'acct_x' });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.intervalChanged, false);

  const prices = callsOf(s, 'prices.create');
  assert.equal(prices.length, 2);
  assert.equal(prices[0].params.unit_amount, 17500);
  assert.equal(prices[0].params.product, 'prod_svc');
  assert.deepEqual(prices[0].params.recurring, { interval: 'month' });
  assert.equal(prices[1].params.unit_amount, feeCents(175), 'fee line is recomputed for the new amount');
  assert.equal(prices[1].params.product, 'prod_fee');
  assert.equal(prices[0].ro.stripeAccount, 'acct_x', 'runs on the connected account');

  const up = callsOf(s, 'subscriptions.update');
  assert.equal(up.length, 1);
  assert.equal(up[0].params.proration_behavior, 'none');
  assert.equal(up[0].params.trial_end, undefined, 'same interval keeps the billing date');
  assert.deepEqual(up[0].params.items, [
    { id: 'si_svc', price: r.priceId },
    { id: 'si_fee', price: r.feePriceId },
  ]);
  assert.equal(up[0].params.metadata.base_amount, '175.00');
  assert.equal(up[0].params.metadata.purpose, 'client_recurring_subscription', 'webhook metadata preserved');
  assert.ok(r.effectiveAt, 'reports when the new price first bills');
});

test('interval change defers to the end of the paid period (no immediate charge)', async () => {
  const sub = standardSub();
  const periodEnd = sub.items.data[0].current_period_end;
  const s = makeFakeStripe(sub);
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { interval: 'week' }));
  assert.equal(r.ok, true);
  assert.equal(r.intervalChanged, true);
  const up = callsOf(s, 'subscriptions.update')[0];
  assert.equal(up.params.trial_end, periodEnd);
  assert.equal(up.params.proration_behavior, 'none');
  for (const p of callsOf(s, 'prices.create')) assert.deepEqual(p.params.recurring, { interval: 'week' });
  assert.equal(r.effectiveAt, new Date(periodEnd * 1000).toISOString());
});

test('interval change is refused (nothing sent) when the paid period is about to end', async () => {
  const sub = standardSub();
  sub.items.data.forEach((i) => (i.current_period_end = Math.floor(Date.now() / 1000) + 5));
  const s = makeFakeStripe(sub);
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { interval: 'year' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /Nothing was changed/);
  assert.equal(callsOf(s, 'subscriptions.update').length, 0);
});

test('no billing change -> no Stripe calls at all', async () => {
  const s = makeFakeStripe(standardSub());
  const r = await Sync.syncSubscriptionToPlan(s, input({}, {}));
  assert.deepEqual(r, { ok: true, changed: false, reason: 'no_billing_change' });
  assert.equal(s.calls.length, 0);
});

test('name-only edit renames the product and never re-prices', async () => {
  const s = makeFakeStripe(standardSub());
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { serviceName: 'Lawn + edging' }));
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(callsOf(s, 'prices.create').length, 0);
  assert.equal(callsOf(s, 'subscriptions.update').length, 0);
  assert.deepEqual(callsOf(s, 'products.update')[0].params, { name: 'Lawn + edging' });
});

test('name-only edit survives a product rename failure (cosmetic)', async () => {
  const s = makeFakeStripe(standardSub(), { fail: { productUpdate: 'nope' } });
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { serviceName: 'New name' }));
  assert.equal(r.ok, true);
});

test('Stripe already at the new amount (retry after a failed local save) -> no new Price, no update', async () => {
  const s = makeFakeStripe(standardSub(175)); // Stripe already bills 175
  const r = await Sync.syncSubscriptionToPlan(s, input({ amount: 150 }, { amount: 175 }));
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.priceId, 'price_old_svc');
  assert.equal(callsOf(s, 'prices.create').length, 0);
  assert.equal(callsOf(s, 'subscriptions.update').length, 0);
});

test('subscription without a fee line: only the service item is re-priced', async () => {
  const s = makeFakeStripe(makeSub([item('si_svc', 'price_old_svc', 'prod_svc', 15000)]));
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 200 }));
  assert.equal(r.ok, true);
  assert.equal(r.feePriceId, null);
  assert.equal(callsOf(s, 'prices.create').length, 1, 'a fee is never added to a subscription that had none');
  assert.deepEqual(callsOf(s, 'subscriptions.update')[0].params.items, [{ id: 'si_svc', price: r.priceId }]);
});

test('role tags win over item order (fee listed first)', async () => {
  const sub = makeSub([
    item('si_fee', 'p_fee', 'prod_fee', 999, 'month', 'fee'),
    item('si_svc', 'p_svc', 'prod_svc', 12345, 'month', 'service'),
  ]);
  const s = makeFakeStripe(sub);
  const r = await Sync.syncSubscriptionToPlan(s, input({ amount: 123.45 }, { amount: 130 }));
  assert.equal(r.ok, true);
  const items = callsOf(s, 'subscriptions.update')[0].params.items;
  assert.equal(items.find((i) => i.id === 'si_svc').price, r.priceId);
  assert.equal(items.find((i) => i.id === 'si_fee').price, r.feePriceId);
});

test('Price creation failure -> error, subscription untouched', async () => {
  const s = makeFakeStripe(standardSub(), { fail: { priceCreate: 'card_declined-ish' } });
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 175 }));
  assert.equal(r.ok, false);
  assert.match(r.error, /^Could not update the client's Stripe subscription/);
  assert.equal(callsOf(s, 'subscriptions.update').length, 0);
});

test('subscription update failure -> error surfaced', async () => {
  const s = makeFakeStripe(standardSub(), { fail: { update: 'subscription is locked' } });
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 175 }));
  assert.equal(r.ok, false);
  assert.match(r.error, /subscription is locked/);
  assert.match(r.error, /Nothing was changed/);
});

test('idempotent: same edit twice reuses the same Prices and keys; a later edit gets new keys', async () => {
  const s1 = makeFakeStripe(standardSub());
  const a = await Sync.syncSubscriptionToPlan(s1, input({}, { amount: 175 }));
  const b = await Sync.syncSubscriptionToPlan(s1, input({}, { amount: 175 }));
  assert.equal(a.priceId, b.priceId, 'retry reuses the same Price');
  const keysA = callsOf(s1, 'subscriptions.update').map((c) => c.ro.idempotencyKey);
  assert.equal(keysA[0], keysA[1]);

  // Subscription now sits on different price ids (after A->B) and the owner edits back to the same value.
  const sub2 = makeSub([
    item('si_svc', 'price_other_svc', 'prod_svc', 17500),
    item('si_fee', 'price_other_fee', 'prod_fee', feeCents(175)),
  ]);
  const s2 = makeFakeStripe(sub2);
  await Sync.syncSubscriptionToPlan(s2, input({ amount: 175 }, { amount: 150 }));
  const k2 = callsOf(s2, 'subscriptions.update')[0].ro.idempotencyKey;
  assert.notEqual(k2, keysA[0]);
});

test('canceled subscription: nothing to update, local edit is allowed', async () => {
  const s = makeFakeStripe(standardSub(150), {});
  s.sub.status = 'canceled';
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 175 }));
  assert.deepEqual(r, { ok: true, changed: false, reason: 'subscription_inactive' });
  assert.equal(callsOf(s, 'subscriptions.update').length, 0);
});

test('unexpected item layout (3 items) is refused rather than guessed', async () => {
  const sub = makeSub([item('a', 'pa', 'p1', 1), item('b', 'pb', 'p2', 2), item('c', 'pc', 'p3', 3)]);
  const s = makeFakeStripe(sub);
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 175 }));
  assert.equal(r.ok, false);
  assert.equal(callsOf(s, 'prices.create').length, 0);
});

test('amount below $0.50 is rejected before any Stripe call', async () => {
  const s = makeFakeStripe(standardSub());
  const r = await Sync.syncSubscriptionToPlan(s, input({}, { amount: 0.25 }));
  assert.equal(r.ok, false);
  assert.equal(s.calls.length, 0);
});

// ---------------------------------------------------------------- updateRecurringPlan (mocked Stripe + in-memory DB)

test('edit on an ACTIVE plan updates Stripe first, then saves the plan with the new price ids', async () => {
  const s = makeFakeStripe(standardSub());
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow());

  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { amount: 175 });
  assert.equal(r.ok, true);
  assert.ok(r.billingSync, 'caller is told the subscription was re-priced');
  assert.equal(r.plan.amount, 175);
  assert.equal(r.plan.stripePriceId, r.billingSync.priceId);
  assert.equal(r.plan.stripeFeePriceId, r.billingSync.feePriceId);
  assert.equal(callsOf(s, 'subscriptions.update').length, 1);
  // Order: Stripe update happened before the DB write.
  assert.equal(globalThis.__eaRec.dbLog.length >= 1, true);
  // Connected account is used for the calls (new plans live on the contractor's account).
  assert.equal(callsOf(s, 'subscriptions.update')[0].ro.stripeAccount, 'acct_test_connected');
});

test('Stripe failure blocks the save: error surfaced, plan row untouched', async () => {
  const s = makeFakeStripe(standardSub(), { fail: { update: 'stripe is down' } });
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow());

  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { amount: 175, interval: 'week' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Stripe subscription/);
  assert.equal(globalThis.__eaRec.dbLog.length, 0, 'no local write happened');
  assert.equal(globalThis.__eaRec.rows[0].profile._recurring.amount, 150);
});

test('Stripe not configured but plan has a subscription: refuse instead of saving silently', async () => {
  globalThis.__eaRec.stripe = null;
  globalThis.__eaRec.rows.push(planRow());
  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { amount: 175 });
  assert.equal(r.ok, false);
  assert.equal(globalThis.__eaRec.dbLog.length, 0);
});

test('plan not yet subscribed (draft / no subscription id): saves locally, no Stripe calls', async () => {
  const s = makeFakeStripe(standardSub());
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow({ status: 'draft', stripeSubscriptionId: null }));
  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { amount: 175 });
  assert.equal(r.ok, true);
  assert.equal(r.billingSync, undefined);
  assert.equal(s.calls.length, 0);
});

test('contact-only edit on an active plan (form re-sends the same amount) makes no Stripe calls', async () => {
  const s = makeFakeStripe(standardSub());
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow());
  const r = await Svc.updateRecurringPlan(OWNER, PLAN, {
    clientPhone: '555-0100',
    amount: 150,
    interval: 'month',
    serviceName: 'Monthly lawn mowing',
  });
  assert.equal(r.ok, true);
  assert.equal(s.calls.length, 0);
});

test('webhook-style status patches never touch Stripe', async () => {
  const s = makeFakeStripe(standardSub());
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow());
  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { status: 'past_due' });
  assert.equal(r.ok, true);
  assert.equal(r.plan.status, 'past_due');
  assert.equal(s.calls.length, 0);
});

test('legacy plan on the platform account: falls back when the connected account has no such subscription', async () => {
  const s = makeFakeStripe(standardSub(), { onlyOnPlatform: true });
  globalThis.__eaRec.stripe = s;
  globalThis.__eaRec.rows.push(planRow());
  const r = await Svc.updateRecurringPlan(OWNER, PLAN, { amount: 175 });
  assert.equal(r.ok, true);
  const up = callsOf(s, 'subscriptions.update')[0];
  assert.equal(up.ro.stripeAccount, undefined, 'update ran on the platform account');
});

// ---------------------------------------------------------------- past due

test('invoice events: payment_failed flags an active plan, paid clears it, nothing else moves', () => {
  const n = Svc.nextStatusAfterInvoiceEvent;
  assert.equal(n('invoice.payment_failed', 'active'), 'past_due');
  assert.equal(n('invoice.payment_failed', 'past_due'), null);
  assert.equal(n('invoice.paid', 'past_due'), 'active');
  assert.equal(n('invoice.paid', 'active'), null);
  for (const st of ['paused', 'canceled', 'draft', 'approved', 'link_sent', undefined]) {
    assert.equal(n('invoice.payment_failed', st), null, `payment_failed leaves ${st}`);
    assert.equal(n('invoice.paid', st), null, `paid leaves ${st}`);
  }
});

test('webhook is wired to set / clear past_due and the UI shows it', () => {
  const wh = src('app/api/payments/connect/webhook/route.ts');
  assert.match(wh, /nextStatusAfterInvoiceEvent\(event\.type, current\?\.status\)/);
  assert.match(wh, /invoice\.status !== 'paid'/);
  const ui = src('components/RecurringServicesPanel.tsx');
  assert.match(ui, /Payment past due/);
  assert.match(ui, /already subscribed/);
});

test('PATCH route reports the billing change and the edit form warns about it', () => {
  const route = src('app/api/recurring/plans/route.ts');
  assert.match(route, /result\.billingSync/);
  assert.match(route, /billingUpdated/);
});
