// Run: node --test scripts/test-recurring-approval-fee.test.mjs
// The client approval page shows the card processing fee when (and only when) the owner's
// "Charge customers a credit card processing fee" setting (chargeCCFee) is on, using the SAME
// calculation as Stripe Checkout. Mocked Stripe + in-memory table. No network, no live Stripe.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { makeFakeStripe } from './fixtures/recurring/fake-stripe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CLIENT_ACTION_SECRET = 'test-secret-recurring';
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
const Fee = await jiti.import(path.join(root, 'lib/recurring-fee.ts'));
const Svc = await jiti.import(path.join(root, 'lib/recurring-services.ts'));
const Tok = await jiti.import(path.join(root, 'lib/client-action-token.ts'));
const Route = await jiti.import(path.join(root, 'app/api/client/recurring/route.ts'));
const Fees = await jiti.import(path.join(root, 'lib/stripe-fees.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const OWNER = 'u1';
const PLAN = 'REC-1';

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
      status: 'link_sent',
      ...over,
    },
  },
  updated_at: new Date().toISOString(),
});
const settingsRow = (chargeCCFee) => ({ id: 'SETTINGS-' + OWNER, user_id: OWNER, profile: { chargeCCFee } });

beforeEach(() => {
  globalThis.__eaRec = { rows: [], dbLog: [], stripe: null, dbFail: false };
});

const token = () => Tok.createClientActionToken({ uid: OWNER, inv: PLAN, typ: 'recurring' });
async function getPlanView() {
  const req = new Request('https://app.example.test/api/client/recurring?token=' + encodeURIComponent(token()));
  req.nextUrl = new URL(req.url);
  const res = await Route.GET(req);
  assert.equal(res.status, 200);
  return (await res.json()).plan;
}

test('recurringFeeView: fee on -> 2.9% + $0.30 on the plan amount, plus the total per charge', () => {
  const v = Fee.recurringFeeView(150, true);
  assert.equal(v.ruleLabel, '2.9% + $0.30 per charge');
  assert.equal(v.feeAmountLabel, '$4.65'); // 150 * 2.9% = 4.35 + 0.30
  assert.equal(v.totalLabel, '$154.65');
  assert.equal(v.feeAmount, 4.65);
  assert.equal(v.totalAmount, 154.65);
});

test('recurringFeeView: fee off -> nothing to show', () => {
  assert.equal(Fee.recurringFeeView(150, false), null);
  assert.equal(Fee.recurringFeeView(150, undefined), null);
});

test('same calculation as the one-off payment fee helper (no second formula)', () => {
  for (const amt of [0.5, 19.99, 150, 1234.56]) {
    const a = Fee.recurringCardFee(amt, true);
    const b = Fees.computeStripeCardFee(amt, { chargeFees: true });
    assert.deepEqual(a, b);
    assert.equal(Fee.recurringCardFee(amt, false).feeAmount, 0);
    assert.equal(Fee.recurringFeeView(amt, true).feeAmount, b.feeAmount);
  }
});

test('GET approval data: fee ON -> processingFee matches what Checkout will charge', async () => {
  globalThis.__eaRec.rows.push(planRow(), settingsRow(true));
  const plan = await getPlanView();
  assert.deepEqual(plan.processingFee, {
    ruleLabel: '2.9% + $0.30 per charge',
    feeAmountLabel: '$4.65',
    totalLabel: '$154.65',
    feeAmount: 4.65,
    totalAmount: 154.65,
  });

  // Checkout on the same plan/setting: service line + fee line equal to what the page showed.
  const stripe = makeFakeStripe(null);
  globalThis.__eaRec.stripe = stripe;
  const r = await Svc.createClientRecurringCheckout({ ownerUserId: OWNER, planId: PLAN, requestUrl: 'https://app.example.test/x' });
  assert.equal(r.ok, true);
  const items = stripe.calls.find((c) => c.fn === 'checkout.sessions.create').params.line_items;
  assert.equal(items.length, 2);
  assert.equal(items[0].price_data.unit_amount, 15000);
  assert.equal(items[1].price_data.unit_amount, Math.round(plan.processingFee.feeAmount * 100));
  const totalCents = items.reduce((n, i) => n + i.price_data.unit_amount, 0);
  assert.equal(totalCents, Math.round(plan.processingFee.totalAmount * 100));
});

test('GET approval data: fee OFF -> no fee shown, and Checkout has only the service line', async () => {
  globalThis.__eaRec.rows.push(planRow(), settingsRow(false));
  const plan = await getPlanView();
  assert.equal(plan.processingFee, null);

  const stripe = makeFakeStripe(null);
  globalThis.__eaRec.stripe = stripe;
  await Svc.createClientRecurringCheckout({ ownerUserId: OWNER, planId: PLAN, requestUrl: 'https://app.example.test/x' });
  const items = stripe.calls.find((c) => c.fn === 'checkout.sessions.create').params.line_items;
  assert.equal(items.length, 1);
  assert.equal(items[0].price_data.unit_amount, 15000);
});

test('GET approval data: setting missing / unreadable -> off (same default as checkout)', async () => {
  globalThis.__eaRec.rows.push(planRow());
  assert.equal((await getPlanView()).processingFee, null);
});

test('GET approval data: already subscribed (active / past due) or canceled plans show no fee block', async () => {
  for (const status of ['active', 'past_due', 'canceled']) {
    globalThis.__eaRec.rows = [planRow({ status }), settingsRow(true)];
    assert.equal((await getPlanView()).processingFee, null, status);
  }
  for (const status of ['draft', 'link_sent', 'approved']) {
    globalThis.__eaRec.rows = [planRow({ status }), settingsRow(true)];
    assert.ok((await getPlanView()).processingFee, status);
  }
});

test('page renders the fee breakdown only from processingFee, and totals the Set up card button', () => {
  const page = src('app/client/subscribe/page.tsx');
  assert.match(page, /plan\?\.processingFee \|\| null/);
  assert.match(page, /!isActive \? plan\?\.processingFee/);
  assert.match(page, /\{fee && \(/);
  assert.match(page, /Card processing fee \(\{fee\.ruleLabel\}\)/);
  assert.match(page, /Total each charge/);
  assert.match(page, /fee \? fee\.totalLabel : plan\?\.amountLabel/);
});

test('checkout uses the shared fee helper', () => {
  const s = src('lib/recurring-services.ts');
  assert.match(s, /recurringCardFee\(plan\.amount, chargeFees\)/);
});
