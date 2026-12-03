// A client's Stripe deposit must update the contractor's amount due and email the contractor,
// whether the Connect webhook or the client's return page reports it first (counted once).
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

/** In-memory Supabase stand-in: select/eq/maybeSingle, update(...).eq(...).select(), auth admin. */
function fakeAdmin(state, { failFirstUpdates = 0 } = {}) {
  let updatesToFail = failFirstUpdates;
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
          // update(...).eq(...).select('id') awaited
          const rows = state[table] || [];
          if (patch) {
            state.updates.push({ table, patch: structuredClone(patch), filters: [...filters] });
            if (updatesToFail > 0) {
              updatesToFail--;
              // someone else saved the row in between: bump updated_at, compare-and-set misses
              for (const r of rows) if (r.id === DOC) r.updated_at = '2026-12-03T16:01:00.000+00:00';
              return resolve({ data: [], error: null });
            }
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

function setup({ failFirstUpdates = 0, piFlagged = false } = {}) {
  const state = {
    estimates: [estimateRow(), { id: `SETTINGS-${OWNER}`, user_id: OWNER, profile: { email: 'owner@example.com' } }],
    payment_accounts: [{ user_id: OWNER, stripe_account_id: ACCT }],
    updates: [],
    emails: [],
    piUpdates: [],
    retrieved: [],
  };
  const stripe = {
    paymentIntents: {
      retrieve: async (id) => ({ id, metadata: piFlagged ? { estimateace_recorded: '1' } : {} }),
      update: async (id, body, opts) => state.piUpdates.push({ id, body, opts }),
    },
    checkout: {
      sessions: {
        retrieve: async (id, _p, opts) => {
          state.retrieved.push({ id, opts });
          return state.sessions?.[id] || Promise.reject(new Error('No such checkout.session'));
        },
      },
    },
  };
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => fakeAdmin(state, { failFirstUpdates }) },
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
  return { state, jp, mocks, cache, stripe };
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

test('planJobPaymentRecord: 50% deposit leaves the estimate pending with the right balance', () => {
  const { jp } = setup();
  const plan = jp.planJobPaymentRecord(estimateRow(), { sessionId: 'cs_1', paymentIntentId: 'pi_1', kind: 'deposit', amount: 104.75 }, 209.5);
  assert.equal(plan.duplicate, false);
  assert.equal(plan.patch.amountPaid, 104.75);
  assert.equal(plan.patch.paymentStatus, 'pending');
  assert.equal(plan.balanceDue, 104.75);
  assert.deepEqual(Object.keys(plan.patch).sort(), ['amountPaid', 'paymentMethod', 'paymentStatus', 'profile', 'updated_at']);
  assert.equal(plan.patch.profile._estimateApprovedAt, '2026-12-03T16:00:17.715Z', 'keeps other profile keys');
  assert.equal(plan.patch.profile._stripePayments[0].id, 'cs_1');

  const again = jp.planJobPaymentRecord({ ...estimateRow(), ...plan.patch }, { sessionId: 'cs_1', kind: 'deposit', amount: 104.75 }, 209.5);
  assert.equal(again.duplicate, true);
  const samePi = jp.planJobPaymentRecord({ ...estimateRow(), ...plan.patch }, { sessionId: 'cs_other', paymentIntentId: 'pi_1', kind: 'deposit', amount: 104.75 }, 209.5);
  assert.equal(samePi.duplicate, true);

  const balance = jp.planJobPaymentRecord({ ...estimateRow(), ...plan.patch }, { sessionId: 'cs_2', kind: 'balance', amount: 104.75 }, 209.5);
  assert.equal(balance.patch.paymentStatus, 'paid');
  assert.equal(balance.patch.amountPaid, 209.5);
  assert.equal(balance.balanceDue, 0);
});

test('webhook records the deposit: only payment fields written, contractor emailed once, PI flagged', async () => {
  const { state, jp } = setup();
  const r = await jp.markDocumentPaidFromJobCheckout(depositSession(), { stripeAccount: ACCT, source: 'webhook' });
  assert.equal(r.ok, true);
  assert.equal(r.amountPaid, 104.75);
  const row = state.estimates.find((x) => x.id === DOC);
  assert.equal(Number(row.amountPaid), 104.75);
  assert.equal(row.paymentStatus, 'pending');
  assert.equal(row.paymentMethod, 'Stripe');
  assert.equal(row.address, 'private', 'other columns untouched');
  assert.equal(state.updates.length, 1);
  assert.ok(state.updates[0].filters.some(([c]) => c === 'updated_at'), 'compare-and-set on updated_at');
  assert.equal(state.emails.length, 1);
  const mail = state.emails[0];
  assert.equal(mail.to, 'owner@example.com');
  assert.match(mail.subject, /^Deposit received: \$104\.75 — Estimate EST-4BCF4C-0265/);
  assert.match(mail.text, /Balance due: \$104\.75/);
  assert.equal(mail.opts.idempotencyKey, 'job-paid:cs_live_A1');
  assert.equal(state.piUpdates.length, 1);
  assert.deepEqual(state.piUpdates[0].opts, { stripeAccount: ACCT });
});

test('webhook + return page reporting the same payment count it once (no second email)', async () => {
  const { state, jp } = setup();
  await jp.markDocumentPaidFromJobCheckout(depositSession(), { stripeAccount: ACCT });
  const second = await jp.markDocumentPaidFromJobCheckout(depositSession(), { stripeAccount: ACCT, source: 'return' });
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(Number(state.estimates.find((x) => x.id === DOC).amountPaid), 104.75);
  assert.equal(state.emails.length, 1);
});

test('a save landing between read and write is retried, not overwritten', async () => {
  const { state, jp } = setup({ failFirstUpdates: 1 });
  const r = await jp.markDocumentPaidFromJobCheckout(depositSession(), { stripeAccount: ACCT });
  assert.equal(r.ok, true);
  assert.equal(state.updates.length, 2);
  assert.equal(Number(state.estimates.find((x) => x.id === DOC).amountPaid), 104.75);
});

test('missing document is an error, never a new stub row', async () => {
  const { state, jp } = setup();
  const s = depositSession();
  s.metadata.invoice_id = 'EST-NOPE';
  const r = await jp.markDocumentPaidFromJobCheckout(s, { stripeAccount: ACCT });
  assert.equal(r.ok, false);
  assert.equal(state.updates.length, 0);
  assert.equal(state.emails.length, 0);
});

test('unpaid (ACH pending) session is not recorded', async () => {
  const { state, jp } = setup();
  const r = await jp.markDocumentPaidFromJobCheckout(depositSession('cs_x', { payment_status: 'unpaid' }), { stripeAccount: ACCT });
  assert.equal(r.ok, false);
  assert.equal(state.updates.length, 0);
});

function loadConfirm(ctx, tokenPayload) {
  const mocks = {
    ...ctx.mocks,
    '@/lib/client-action-token': {
      verifyClientActionToken: (t) => (t === 'good' ? { ok: true, payload: tokenPayload } : { ok: false, error: 'Invalid link' }),
    },
  };
  return loadTsModule('app/api/client/checkout/confirm/route.ts', mocks, ctx.cache);
}
const req = (body) => ({ json: async () => body });

test('return page confirm: records the paid session from the owner\'s own connected account', async () => {
  const ctx = setup();
  ctx.state.sessions = { cs_live_A1: depositSession() };
  const route = loadConfirm(ctx, { uid: OWNER, inv: DOC, typ: 'estimate' });
  const res = await route.POST(req({ token: 'good', sessionId: 'cs_live_A1' }));
  assert.equal(res.status, 200);
  assert.equal(res.data.recorded, true);
  assert.deepEqual(ctx.state.retrieved[0].opts, { stripeAccount: ACCT });
  assert.equal(Number(ctx.state.estimates.find((x) => x.id === DOC).amountPaid), 104.75);
  assert.equal(ctx.state.emails.length, 1);
  // Reload of the page (same session) does nothing more
  const again = await route.POST(req({ token: 'good', sessionId: 'cs_live_A1' }));
  assert.equal(again.data.duplicate, true);
  assert.equal(ctx.state.emails.length, 1);
});

test('return page confirm: refuses a session for another document / bad token / bad id', async () => {
  const ctx = setup();
  const other = depositSession('cs_live_B2');
  other.metadata.invoice_id = 'EST-4BCF4C-0001';
  ctx.state.sessions = { cs_live_B2: other };
  const route = loadConfirm(ctx, { uid: OWNER, inv: DOC, typ: 'estimate' });
  assert.equal((await route.POST(req({ token: 'good', sessionId: 'cs_live_B2' }))).status, 403);
  assert.equal((await route.POST(req({ token: 'bad', sessionId: 'cs_live_B2' }))).status, 400);
  assert.equal((await route.POST(req({ token: 'good', sessionId: 'pi_123' }))).status, 400);
  assert.equal((await route.POST(req({ token: 'good', sessionId: 'cs_live_missing' }))).status, 404);
  assert.equal(ctx.state.updates.length, 0);
});

test('return page confirm: ACH still processing is reported pending, not recorded', async () => {
  const ctx = setup();
  ctx.state.sessions = { cs_live_C3: depositSession('cs_live_C3', { payment_status: 'unpaid' }) };
  const route = loadConfirm(ctx, { uid: OWNER, inv: DOC, typ: 'estimate' });
  const res = await route.POST(req({ token: 'good', sessionId: 'cs_live_C3' }));
  assert.equal(res.data.pending, true);
  assert.equal(ctx.state.updates.length, 0);
});

test('checkout success URL carries the session id and the approve page confirms it', () => {
  const checkout = fs.readFileSync(path.join(root, 'app/api/client/checkout/route.ts'), 'utf8');
  assert.match(checkout, /&paid=1&session_id=\{CHECKOUT_SESSION_ID\}/);
  const page = fs.readFileSync(path.join(root, 'app/client/approve/page.tsx'), 'utf8');
  assert.match(page, /\/api\/client\/checkout\/confirm/);
  assert.match(page, /searchParams\.get\('session_id'\)/);
});

test('Connect webhook logs each delivery and asks Stripe to retry temporary failures', () => {
  const s = fs.readFileSync(path.join(root, 'app/api/payments/connect/webhook/route.ts'), 'utf8');
  assert.match(s, /console\.info\('connect webhook event'/);
  assert.match(s, /if \(r\.retry\) throw new Error/);
});

test('editor save during a server-recorded payment keeps the payment (write-merged)', () => {
  const sync = loadTsModule('lib/document-sync.ts');
  const base = estimateRow();
  const remote = { ...estimateRow(), amountPaid: 104.75, paymentMethod: 'Stripe', updated_at: '2026-12-03T16:02:00Z', profile: { ...base.profile, _stripePayments: [{ id: 'cs_1' }] } };
  const local = { ...estimateRow(), jobName: 'Edited name' };
  const d = sync.decideDocumentSync(base, local, remote);
  assert.equal(d.action, 'write-merged');
  assert.equal(d.media.payment.amountPaid, 104.75);
  const out = sync.applyMergedMedia(local, d.media);
  assert.equal(out.amountPaid, 104.75);
  assert.equal(out.paymentMethod, 'Stripe');
  assert.equal(out.jobName, 'Edited name');
  assert.deepEqual(out.profile._stripePayments, [{ id: 'cs_1' }]);

  // The contractor changed the payment fields themselves: their edit wins as before.
  const localPaid = { ...local, amountPaid: 50, paymentMethod: 'Cash' };
  const d2 = sync.decideDocumentSync(base, localPaid, remote);
  assert.equal(d2.media.payment, undefined);
});
