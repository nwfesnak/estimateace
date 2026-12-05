// Contractor Send preview must use resolveAmountDue (#118): "Deposit received" or
// "Remaining deposit $X" after a deposit is paid — never the original full deposit.
// Optional: Checkout sessions expire, leftover open sessions are expired, and a
// second deposit payment after the deposit is covered is recorded and flagged
// (no auto-refund) with emails to the contractor and admin@estimateace.com.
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

const { contractorDepositPreview, detectDepositOverpayment, resolveAmountDue } = loadTsModule('lib/stripe-fees.ts');
const dep = { depositPercent: 10, showDepositOnApproval: true, depositMinimumAmount: 0 };

test('send preview: nothing paid → Deposit due for the full deposit', () => {
  const p = contractorDepositPreview({ documentType: 'estimate', grandTotal: 1000, amountPaid: 0, estimateApproved: true, ...dep });
  assert.equal(p.showSection, true);
  assert.equal(p.payLabel, 'Deposit due');
  assert.equal(p.displayAmount, 100);
  assert.equal(p.payDepositBase, 100);
  assert.equal(p.showPayDeposit, true);
  assert.equal(p.depositCovered, false);
  assert.equal(p.uponApproval, false);
});

test('send preview: unapproved unpaid uses "Upon approval" and the full deposit', () => {
  const p = contractorDepositPreview({ documentType: 'estimate', grandTotal: 1000, amountPaid: 0, estimateApproved: false, ...dep });
  assert.equal(p.uponApproval, true);
  assert.equal(p.payLabel, 'Deposit due');
  assert.equal(p.displayAmount, 100);
});

test('send preview: deposit fully paid → Deposit received, hide Pay Deposit Now', () => {
  const p = contractorDepositPreview({ documentType: 'estimate', grandTotal: 1000, amountPaid: 100, estimateApproved: true, ...dep });
  assert.equal(p.payLabel, 'Deposit received');
  assert.equal(p.displayAmount, 100);
  assert.equal(p.amountDueNow, 0);
  assert.equal(p.depositCovered, true);
  assert.equal(p.showPayDeposit, false);
  assert.equal(p.payDepositBase, 0);
  assert.equal(p.uponApproval, false);
  // Never show the original full deposit as still due once it is paid.
  assert.equal(p.displayAmount, p.amountPaid);
});

test('send preview: partial deposit → Remaining deposit $X, Pay Deposit Now uses remainder', () => {
  const p = contractorDepositPreview({ documentType: 'estimate', grandTotal: 1000, amountPaid: 40, estimateApproved: true, ...dep });
  assert.equal(p.payLabel, 'Remaining deposit');
  assert.equal(p.displayAmount, 60);
  assert.equal(p.payDepositBase, 60);
  assert.equal(p.showPayDeposit, true);
  assert.equal(p.depositPartlyPaid, true);
  assert.match(p.topUpNote, /remaining deposit of \$60\.00/);
  assert.equal(p.uponApproval, false);
});

test('send preview: prices raised after deposit → remaining difference only', () => {
  const p = contractorDepositPreview({ documentType: 'estimate', grandTotal: 1500, amountPaid: 100, estimateApproved: true, ...dep });
  assert.equal(p.payLabel, 'Remaining deposit');
  assert.equal(p.displayAmount, 50);
  assert.equal(p.payDepositBase, 50);
  assert.equal(p.depositDue, 150);
});

test('send preview helper matches resolveAmountDue (no duplicated math)', () => {
  const cases = [
    { grandTotal: 1000, amountPaid: 0 },
    { grandTotal: 1000, amountPaid: 100 },
    { grandTotal: 1000, amountPaid: 40 },
    { grandTotal: 1500, amountPaid: 100 },
    { grandTotal: 500, amountPaid: 100 },
  ];
  for (const c of cases) {
    const due = resolveAmountDue({ documentType: 'estimate', ...c, ...dep });
    const p = contractorDepositPreview({ documentType: 'estimate', ...c, estimateApproved: true, ...dep });
    assert.equal(p.payLabel, due.payLabel);
    assert.equal(p.amountDueNow, due.amountDueNow);
    assert.equal(p.depositCovered, due.depositCovered);
    assert.equal(p.depositPartlyPaid, due.depositPartlyPaid);
    assert.equal(p.payDepositBase, due.depositCovered || due.amountDueNow < 0.5 ? 0 : due.amountDueNow);
  }
});

test('send preview: invoices have no deposit section', () => {
  const p = contractorDepositPreview({ documentType: 'invoice', grandTotal: 1000, amountPaid: 100, ...dep });
  assert.equal(p.showSection, false);
  assert.equal(p.showPayDeposit, false);
});

test('editor Send preview uses contractorDepositPreview and the client-page labels', () => {
  const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
  assert.match(page, /contractorDepositPreview/);
  assert.match(page, /getContractorDepositPreview/);
  assert.match(page, /payDepositBase/);
  assert.match(page, /data-testid="send-preview-deposit"/);
  assert.match(page, /data-testid="send-preview-deposit-label"/);
  assert.match(page, /data-testid="send-preview-pay-deposit"/);
  assert.match(page, /Deposit received/);
  assert.match(page, /preview\.payLabel/);
  // Old math (full deposit, ignoring amountPaid) must not drive the Send preview line.
  assert.doesNotMatch(
    page,
    /depositBase = grandTotal \* \(jobSettings\.depositPercentage \|\| 0\) \/ 100/
  );
});

// ───────────────────────── overpayment detection ─────────────────────────

test('detectDepositOverpayment: second deposit after covered is flagged, no refund implied', () => {
  const r = detectDepositOverpayment({
    documentType: 'estimate',
    grandTotal: 1000,
    amountPaidBefore: 100,
    paymentKind: 'deposit',
    paymentAmount: 100,
    ...dep,
  });
  assert.equal(r.overpayment, true);
  assert.equal(r.reason, 'deposit_already_covered');
  assert.equal(r.excess, 100);
  assert.equal(r.depositRemainingBefore, 0);
});

test('detectDepositOverpayment: payment larger than remaining deposit is flagged', () => {
  const r = detectDepositOverpayment({
    documentType: 'estimate',
    grandTotal: 1000,
    amountPaidBefore: 40,
    paymentKind: 'deposit',
    paymentAmount: 100,
    ...dep,
  });
  assert.equal(r.overpayment, true);
  assert.equal(r.reason, 'deposit_exceeds_remaining');
  assert.equal(r.excess, 40);
  assert.equal(r.depositRemainingBefore, 60);
});

test('detectDepositOverpayment: first deposit or exact remainder is not an overpayment', () => {
  const first = detectDepositOverpayment({
    documentType: 'estimate',
    grandTotal: 1000,
    amountPaidBefore: 0,
    paymentKind: 'deposit',
    paymentAmount: 100,
    ...dep,
  });
  assert.equal(first.overpayment, false);
  const exact = detectDepositOverpayment({
    documentType: 'estimate',
    grandTotal: 1000,
    amountPaidBefore: 40,
    paymentKind: 'deposit',
    paymentAmount: 60,
    ...dep,
  });
  assert.equal(exact.overpayment, false);
  const invoice = detectDepositOverpayment({
    documentType: 'invoice',
    grandTotal: 1000,
    amountPaidBefore: 100,
    paymentKind: 'balance',
    paymentAmount: 900,
    ...dep,
  });
  assert.equal(invoice.overpayment, false);
});

// ───────────────────────── checkout expiry + record overpayment ─────────────────────────

const OWNER = '4bcf4c61-0000-4000-8000-000000000000';
const DOC = 'EST-4BCF4C-0265';
const ACCT = 'acct_OWNER123';

function estimateRow(extra = {}) {
  return {
    id: DOC,
    user_id: OWNER,
    invoiceNumber: DOC,
    documentType: 'estimate',
    jobName: 'Test payment ',
    items: [{ id: 1, qty: 1, price: 200, total: 200, description: 'test deposit and payment' }],
    taxAmount: 9.5,
    taxRate: 4.75,
    amountPaid: 0,
    paymentStatus: 'pending',
    paymentMethod: '',
    address: 'private',
    profile: { depositPercentage: '50', _estimateApprovedAt: '2026-12-03T16:00:17.715Z' },
    updated_at: '2026-12-03T16:00:17.715+00:00',
    ...extra,
  };
}

function fakeAdmin(state) {
  const match = (row, filters) => filters.every(([c, v]) => String(row[c]) === String(v));
  return {
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'auth@example.com' } } }) } },
    from(table) {
      const filters = [];
      let patch = null;
      const q = {
        select: () => q,
        eq: (c, v) => (filters.push([c, v]), q),
        limit: () => q,
        update: (p) => ((patch = p), q),
        maybeSingle: async () => {
          const rows = state[table] || [];
          const hit = rows.find((r) => match(r, filters));
          return { data: hit ? structuredClone(hit) : null, error: null };
        },
        then(resolve) {
          const rows = state[table] || [];
          if (patch) {
            state.updates.push({ table, patch: structuredClone(patch), filters: [...filters] });
            const hits = rows.filter((r) => match(r, filters));
            for (const r of hits) Object.assign(r, structuredClone(patch));
            return resolve({ data: hits.map((r) => ({ id: r.id })), error: null });
          }
          return resolve({ data: rows.filter((r) => match(r, filters)), error: null });
        },
      };
      return q;
    },
  };
}

function setup(openSessions = []) {
  const state = {
    estimates: [estimateRow(), { id: `SETTINGS-${OWNER}`, user_id: OWNER, profile: { email: 'owner@example.com' } }],
    payment_accounts: [{ user_id: OWNER, stripe_account_id: ACCT }],
    updates: [],
    emails: [],
    piUpdates: [],
    expired: [],
    listed: [],
    refunds: [],
    createdSessions: [],
    openSessions: [...openSessions],
  };
  const stripe = {
    paymentIntents: {
      retrieve: async (id) => ({ id, metadata: {} }),
      update: async (id, body, opts) => state.piUpdates.push({ id, body, opts }),
    },
    refunds: {
      create: async (body, opts) => {
        state.refunds.push({ body, opts });
        return { id: 're_test' };
      },
    },
    checkout: {
      sessions: {
        list: async (params, opts) => {
          state.listed.push({ params, opts });
          return { data: state.openSessions };
        },
        expire: async (id, _body, opts) => {
          state.expired.push({ id, opts });
          state.openSessions = state.openSessions.filter((s) => s.id !== id);
          return { id, status: 'expired' };
        },
        create: async (params, opts) => {
          state.createdSessions.push({ params, opts });
          return { id: 'cs_new_1', url: 'https://checkout.stripe.test/cs_new_1' };
        },
      },
    },
  };
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => fakeAdmin(state) },
    '@/lib/stripe-server': { getStripe: () => stripe, getAppUrl: () => 'https://app.example', getStripeMode: () => 'live' },
    '@/lib/notifications': {
      sendEmailNotification: async (to, subject, text, opts) => {
        state.emails.push({ to, subject, text, opts });
        return { ok: true };
      },
    },
    'next/server': { NextResponse: { json: (data, init) => ({ status: init?.status ?? 200, data }) } },
  };
  const cache = new Map();
  const jp = loadTsModule('lib/job-payments.ts', mocks, cache);
  return { state, jp, stripe };
}

function depositSession(id = 'cs_live_A1', extra = {}) {
  return {
    id,
    payment_status: 'paid',
    payment_intent: 'pi_1',
    amount_total: 10475,
    metadata: {
      purpose: 'job_payment',
      payment_kind: 'deposit',
      supabase_user_id: OWNER,
      invoice_id: DOC,
      invoice_number: DOC,
      document_type: 'estimate',
      base_amount: '104.75',
    },
    ...extra,
  };
}

test('jobCheckoutExpiresAt is between 30 minutes and 24 hours from now', () => {
  const { jp } = setup();
  const now = Date.parse('2026-12-05T12:00:00.000Z');
  const at = jp.jobCheckoutExpiresAt(now);
  const delta = at - Math.floor(now / 1000);
  assert.equal(delta, 24 * 60 * 60);
  assert.ok(delta >= jp.JOB_CHECKOUT_EXPIRES_MIN_SECONDS);
  assert.ok(delta <= jp.JOB_CHECKOUT_EXPIRES_MAX_SECONDS);
});

test('createJobCheckoutSession source sets expires_at and expires prior open sessions', () => {
  const src = fs.readFileSync(path.join(root, 'lib/job-payments.ts'), 'utf8');
  assert.match(src, /expires_at: jobCheckoutExpiresAt\(\)/);
  assert.match(src, /expireOpenJobCheckoutSessions/);
  assert.match(src, /checkout\.sessions\.expire/);
  assert.doesNotMatch(src, /refunds\.create/);
  assert.match(src, /did not automatically refund/);
});

test('expireOpenJobCheckoutSessions expires other open sessions for this document only', async () => {
  const open = [
    { id: 'cs_old', metadata: { purpose: 'job_payment', invoice_id: DOC } },
    { id: 'cs_keep', metadata: { purpose: 'job_payment', invoice_id: DOC } },
    { id: 'cs_other_doc', metadata: { purpose: 'job_payment', invoice_id: 'EST-OTHER' } },
    { id: 'cs_unrelated', metadata: { purpose: 'something_else', invoice_id: DOC } },
  ];
  const { state, jp } = setup(open);
  const r = await jp.expireOpenJobCheckoutSessions({ invoiceId: DOC, stripeAccount: ACCT, exceptSessionId: 'cs_keep' });
  assert.deepEqual(r.expired, ['cs_old']);
  assert.deepEqual(state.expired, [{ id: 'cs_old', opts: { stripeAccount: ACCT } }]);
  assert.equal(state.refunds.length, 0);
  assert.deepEqual(state.listed[0].params, { status: 'open', limit: 100 });
  assert.deepEqual(state.listed[0].opts, { stripeAccount: ACCT });
});

test('second deposit after the first is recorded, flagged, emailed, not refunded, leftover sessions expired', async () => {
  const { state, jp } = setup();
  // First payment covers the $104.75 deposit (50% of $209.50).
  const first = await jp.markDocumentPaidFromJobCheckout(depositSession(), { stripeAccount: ACCT, source: 'webhook' });
  assert.equal(first.ok, true);
  assert.equal(first.amountPaid, 104.75);
  const firstEmails = state.emails.length;
  assert.equal(firstEmails, 1);
  assert.match(state.emails[0].subject, /^Deposit received:/);
  assert.equal(state.refunds.length, 0);

  // A Checkout tab left open from before the first payment, plus the completing session.
  state.openSessions = [
    { id: 'cs_stale_open', metadata: { purpose: 'job_payment', invoice_id: DOC } },
    { id: 'cs_live_OVER', metadata: { purpose: 'job_payment', invoice_id: DOC } },
  ];
  const over = depositSession('cs_live_OVER', { payment_intent: 'pi_2' });
  const second = await jp.markDocumentPaidFromJobCheckout(over, { stripeAccount: ACCT, source: 'webhook' });
  assert.equal(second.ok, true);
  assert.equal(second.amountPaid, 209.5);
  const row = state.estimates.find((x) => x.id === DOC);
  const payments = row.profile._stripePayments;
  const flagged = payments.find((p) => p.id === 'cs_live_OVER');
  assert.equal(flagged.overpayment, true);
  assert.equal(flagged.overpaymentReason, 'deposit_already_covered');
  assert.equal(flagged.excess, 104.75);
  // Charge is kept on the document — no refund API call.
  assert.equal(state.refunds.length, 0);
  const newMails = state.emails.slice(firstEmails);
  assert.equal(newMails.length, 2);
  const contractor = newMails.find((m) => m.to === 'owner@example.com');
  const admin = newMails.find((m) => m.to === 'admin@estimateace.com');
  assert.ok(contractor, 'contractor is notified');
  assert.ok(admin, 'Nathan (admin@estimateace.com) is notified');
  assert.match(contractor.subject, /Extra payment received \(deposit already paid\)/);
  assert.match(contractor.text, /did not automatically refund/);
  assert.equal(contractor.opts.idempotencyKey, 'job-paid:cs_live_OVER');
  assert.equal(admin.opts.idempotencyKey, 'job-paid-overpay-admin:cs_live_OVER');
  assert.match(admin.subject, /^FYI:/);
  assert.ok(state.expired.some((e) => e.id === 'cs_stale_open'));
  assert.ok(!state.expired.some((e) => e.id === 'cs_live_OVER'), 'the completed session is not expired');
});
