// Estimate deposit already paid must not be asked for (or charged) again when the client
// reopens the approval link. If prices rose after the deposit, only the difference is due.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, mocks = {}, moduleCache = new Map()) {
  const full = path.join(root, relPath);
  if (moduleCache.has(full)) return moduleCache.get(full).exports;
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  moduleCache.set(full, mod);
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/') || spec.startsWith('.')) {
      const target = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(full), spec);
      for (const c of [target + '.ts', target + '.tsx', path.join(target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks, moduleCache);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const { resolveAmountDue, estimateDepositPending } = loadTsModule('lib/stripe-fees.ts');
const dep = { depositPercent: 10, showDepositOnApproval: true, depositMinimumAmount: 0 };

test('estimate, nothing paid: full deposit due (unchanged)', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 0, ...dep });
  assert.equal(r.payKind, 'deposit');
  assert.equal(r.depositDue, 100);
  assert.equal(r.amountDueNow, 100);
  assert.equal(r.depositRemaining, 100);
  assert.equal(r.depositCovered, false);
  assert.equal(r.depositPartlyPaid, false);
  assert.equal(r.payLabel, 'Deposit due');
});

test('estimate, deposit fully paid: 0 due, deposit covered', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 100, ...dep });
  assert.equal(r.depositDue, 100);
  assert.equal(r.amountDueNow, 0);
  assert.equal(r.depositRemaining, 0);
  assert.equal(r.depositCovered, true);
  assert.equal(r.payLabel, 'Deposit received');
});

test('estimate, partial deposit paid: only the remainder', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 40, ...dep });
  assert.equal(r.amountDueNow, 60);
  assert.equal(r.depositRemaining, 60);
  assert.equal(r.depositCovered, false);
  assert.equal(r.depositPartlyPaid, true);
  assert.equal(r.payLabel, 'Remaining deposit');
});

test('prices raised after deposit: only the deposit difference', () => {
  // 10% of $1,500 = $150 deposit; $100 already paid → $50 more.
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 1500, amountPaid: 100, ...dep });
  assert.equal(r.depositDue, 150);
  assert.equal(r.amountDueNow, 50);
  assert.equal(r.depositPartlyPaid, true);
});

test('prices lowered after deposit: 0 due, never negative', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 500, amountPaid: 100, ...dep });
  assert.equal(r.depositDue, 50);
  assert.equal(r.amountDueNow, 0);
  assert.equal(r.depositRemaining, 0);
  assert.equal(r.depositCovered, true);
  // Deposit itself dropped under $0.50 but a deposit was paid: still covered, not full balance.
  const tiny = resolveAmountDue({ documentType: 'estimate', grandTotal: 4, amountPaid: 1, ...dep });
  assert.equal(tiny.amountDueNow, 0);
  assert.equal(tiny.depositCovered, true);
});

test('remaining under the $0.50 Stripe minimum counts as covered; $0.50 is still due', () => {
  const under = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 99.51, ...dep });
  assert.equal(under.depositRemaining, 0.49);
  assert.equal(under.depositCovered, true);
  const exact = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 99.5, ...dep });
  assert.equal(exact.depositRemaining, 0.5);
  assert.equal(exact.depositCovered, false);
  assert.equal(exact.amountDueNow, 0.5);
});

test('prices fell under the deposit minimum after a deposit was paid: 0 due on the estimate', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 400, amountPaid: 100, ...dep, depositMinimumAmount: 500 });
  assert.equal(r.amountDueNow, 0);
  assert.equal(r.depositCovered, true);
  // Nothing paid and under the minimum: unchanged (asks the remaining balance).
  const unpaid = resolveAmountDue({ documentType: 'estimate', grandTotal: 400, amountPaid: 0, ...dep, depositMinimumAmount: 500 });
  assert.equal(unpaid.payKind, 'balance');
  assert.equal(unpaid.amountDueNow, 400);
});

test('cents rounding on the remaining deposit', () => {
  const r = resolveAmountDue({ documentType: 'estimate', grandTotal: 1047.5, amountPaid: 50, depositPercent: 10 });
  assert.equal(r.depositDue, 104.75);
  assert.equal(r.amountDueNow, 54.75);
});

test('estimate with deposits off: unchanged (asks remaining balance)', () => {
  const off = resolveAmountDue({ documentType: 'estimate', grandTotal: 1000, amountPaid: 0, ...dep, showDepositOnApproval: false });
  assert.equal(off.payKind, 'balance');
  assert.equal(off.amountDueNow, 1000);
  const tiny = resolveAmountDue({ documentType: 'estimate', grandTotal: 4, amountPaid: 0, ...dep });
  assert.equal(tiny.payKind, 'balance');
  assert.equal(tiny.amountDueNow, 4);
});

test('invoice balance unchanged: total − amountPaid', () => {
  const inv = resolveAmountDue({ documentType: 'invoice', grandTotal: 1000, amountPaid: 100, ...dep });
  assert.equal(inv.payKind, 'balance');
  assert.equal(inv.amountDueNow, 900);
  assert.equal(inv.balanceDue, 900);
  assert.equal(inv.depositCovered, false);
  assert.equal(inv.payLabel, 'Balance due (after deposit)');
  const paid = resolveAmountDue({ documentType: 'invoice', grandTotal: 1000, amountPaid: 1000, ...dep });
  assert.equal(paid.amountDueNow, 0);
});

test('editor estimateDepositPending still: pending only when nothing paid', () => {
  assert.equal(estimateDepositPending({ grandTotal: 1000, amountPaid: 0, ...dep }).pending, true);
  assert.equal(estimateDepositPending({ grandTotal: 1000, amountPaid: 100, ...dep }).pending, false);
});

// ───────────────────────── checkout route (mocked Stripe / Supabase) ─────────────────────────

const OWNER = 'owner-1';
const DOC = 'EST-TEST-0001';

function estimateRow(extra = {}) {
  return {
    id: DOC,
    user_id: OWNER,
    invoiceNumber: DOC,
    documentType: 'estimate',
    jobName: 'Deck',
    items: [{ id: 1, qty: 1, price: 1000, total: 1000, description: 'Deck' }],
    taxAmount: 0,
    amountPaid: 0,
    paymentStatus: 'pending',
    emails: [],
    profile: { depositPercentage: 10, showDepositOnApproval: true },
    ...extra,
  };
}

function setupCheckout(row) {
  const state = {
    estimates: [row, { id: `SETTINGS-${OWNER}`, user_id: OWNER, profile: {} }],
    sessions: [],
  };
  const admin = {
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'owner@example.com' } } }) } },
    from(table) {
      const filters = [];
      const q = {
        select: () => q,
        eq: (c, v) => (filters.push([c, v]), q),
        limit: () => q,
        maybeSingle: async () => {
          const hit = (state.estimates || []).find((r) => filters.every(([c, v]) => String(r[c]) === String(v)));
          return { data: hit ? structuredClone(hit) : null, error: null };
        },
      };
      void table;
      return q;
    },
  };
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/client-action-token': {
      verifyClientActionToken: (t) =>
        t === 'good' ? { ok: true, payload: { uid: OWNER, inv: DOC, typ: 'estimate' } } : { ok: false, error: 'Invalid link' },
    },
    '@/lib/job-payments': {
      CARD_PAYMENTS_NOT_SET_UP_CODE: 'card_payments_not_set_up',
      createJobCheckoutSession: async (input) => {
        state.sessions.push(input);
        return { ok: true, url: 'https://checkout.stripe.test/cs_1', mode: 'payment' };
      },
    },
    '@/lib/stripe-server': { getAppUrl: () => 'https://app.example', getStripe: () => null, getStripeMode: () => 'test' },
    'next/server': { NextResponse: { json: (data, init) => ({ status: init?.status ?? 200, data }) } },
  };
  const route = loadTsModule('app/api/client/checkout/route.ts', mocks);
  return { state, route };
}

const req = (body) => ({ json: async () => body, url: 'https://app.example/api/client/checkout' });

test('checkout: deposit fully paid → 409 Deposit already paid, no Stripe session', async () => {
  const { state, route } = setupCheckout(estimateRow({ amountPaid: 100 }));
  const res = await route.POST(req({ token: 'good', kind: 'deposit', amount: 100 }));
  assert.equal(res.status, 409);
  assert.equal(res.data.error, 'Deposit already paid');
  assert.equal(res.data.code, 'deposit_already_paid');
  assert.equal(state.sessions.length, 0);
});

test('checkout: prices lowered after deposit → 409, no Stripe session', async () => {
  const { state, route } = setupCheckout(
    estimateRow({ amountPaid: 100, items: [{ id: 1, qty: 1, price: 500, total: 500 }] })
  );
  const res = await route.POST(req({ token: 'good', kind: 'deposit' }));
  assert.equal(res.status, 409);
  assert.equal(state.sessions.length, 0);
});

test('checkout: nothing paid → charges the full deposit', async () => {
  const { state, route } = setupCheckout(estimateRow());
  const res = await route.POST(req({ token: 'good', kind: 'deposit' }));
  assert.equal(res.status, 200);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].amount, 100);
  assert.equal(state.sessions[0].paymentKind, 'deposit');
});

test('checkout: prices raised after deposit → charges only the difference, kind deposit', async () => {
  const { state, route } = setupCheckout(
    estimateRow({ amountPaid: 100, items: [{ id: 1, qty: 1, price: 1500, total: 1500 }] })
  );
  // Browser posts the old full deposit; the server ignores it.
  const res = await route.POST(req({ token: 'good', kind: 'deposit', amount: 150 }));
  assert.equal(res.status, 200);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].amount, 50);
  assert.equal(state.sessions[0].paymentKind, 'deposit');
});

test('checkout: partial deposit paid → charges the remainder', async () => {
  const { state, route } = setupCheckout(estimateRow({ amountPaid: 40 }));
  const res = await route.POST(req({ token: 'good', kind: 'deposit' }));
  assert.equal(res.status, 200);
  assert.equal(state.sessions[0].amount, 60);
});

test('checkout: invoice balance unchanged (total − amountPaid)', async () => {
  const { state, route } = setupCheckout(
    estimateRow({ id: DOC, documentType: 'invoice', amountPaid: 100 })
  );
  const res = await route.POST(req({ token: 'good', kind: 'balance' }));
  assert.equal(res.status, 200);
  assert.equal(state.sessions[0].amount, 900);
  assert.equal(state.sessions[0].paymentKind, 'balance');
});

test('checkout: covered deposit with card fee on → still refused, no session', async () => {
  const { state, route } = setupCheckout(
    estimateRow({ amountPaid: 100, profile: { depositPercentage: 10, showDepositOnApproval: true, chargeCCFee: true, ccFeePercentage: 3 } })
  );
  const res = await route.POST(req({ token: 'good', kind: 'deposit' }));
  assert.equal(res.status, 409);
  assert.equal(state.sessions.length, 0);
});

// ───────────────────────── recording a top-up ─────────────────────────

test('recording a deposit top-up adds to amountPaid (kind deposit, not fully paid)', () => {
  const jp = loadTsModule('lib/job-payments.ts', {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => null },
    '@/lib/stripe-server': { getStripe: () => null, getAppUrl: () => 'https://app.example', getStripeMode: () => 'test' },
  });
  const row = estimateRow({ amountPaid: 100, profile: { depositPercentage: 10, _stripePayments: [{ id: 'cs_first', amount: 100 }] } });
  const plan = jp.planJobPaymentRecord(row, { sessionId: 'cs_topup', kind: 'deposit', amount: 50 }, 1500);
  assert.equal(plan.duplicate, false);
  assert.equal(plan.patch.amountPaid, 150);
  assert.equal(plan.patch.paymentStatus, 'pending');
  assert.equal(plan.balanceDue, 1350);
  const again = jp.planJobPaymentRecord(
    { ...row, amountPaid: 150, profile: plan.patch.profile },
    { sessionId: 'cs_topup', kind: 'deposit', amount: 50 },
    1500
  );
  assert.equal(again.duplicate, true);
});

// ───────────────────────── approve page source ─────────────────────────

test('approve page: covered deposit hides Pay and shows Deposit received; 0 from server is not replaced', () => {
  const page = fs.readFileSync(path.join(root, 'app/client/approve/page.tsx'), 'utf8');
  assert.match(page, /const hasServerDue =/);
  assert.doesNotMatch(page, /Number\(doc\?\.amountDueNow\) > 0\s*\?\s*Number\(doc\?\.amountDueNow\)/);
  assert.match(page, /data-testid="approve-deposit-received"/);
  assert.match(page, /data-testid="approve-deposit-covered"/);
  assert.match(page, /Deposit received — \{money\(amountPaid\)\}/);
  assert.match(page, /canPay &&\s*!depositCovered &&/);
  assert.match(page, /'Deposit paid'/);
  assert.doesNotMatch(page, /PDF/);
});
