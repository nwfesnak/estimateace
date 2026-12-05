// Apple Pay / Google Pay on client deposit Checkout (Stripe-hosted, direct charge on the
// contractor's connected account). Wallets ride on `card`, so every non-bank session must
// allow `card`, and Checkout must never get the PaymentIntent-only `automatic_payment_methods`.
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

const ACCT = 'acct_OWNER123';

/** `reject(params)` returns an Error to simulate Stripe refusing a request, else undefined. */
function setup(reject = () => undefined) {
  const calls = [];
  const stripe = {
    checkout: {
      sessions: {
        create: async (params, opts) => {
          calls.push({ params: structuredClone(params), opts });
          const err = reject(params);
          if (err) throw err;
          return { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' };
        },
      },
    },
  };
  const admin = {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data: { user_id: 'u1', stripe_account_id: ACCT, charges_enabled: true },
          error: null,
        }),
      };
      return q;
    },
  };
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/stripe-server': {
      getStripe: () => stripe,
      getAppUrl: () => 'https://app.example',
      getStripeMode: () => 'test',
    },
  };
  const mod = loadTsModule('lib/job-payments.ts', mocks);
  return { calls, mod };
}

const input = (extra = {}) => ({
  ownerUserId: 'u1',
  amount: 100,
  invoiceId: 'EST-1',
  invoiceNumber: 'EST-1',
  documentType: 'estimate',
  paymentKind: 'deposit',
  passProcessingFee: false,
  ...extra,
});

test('checkoutPaymentMethodTypes: card is present unless bank-only', () => {
  const { mod } = setup();
  assert.deepEqual(mod.checkoutPaymentMethodTypes('card'), ['card']);
  assert.deepEqual(mod.checkoutPaymentMethodTypes('auto'), ['card', 'us_bank_account']);
  assert.deepEqual(mod.checkoutPaymentMethodTypes('bank'), ['us_bank_account']);
});

test('no-fee deposit: one Stripe call, card + bank (Apple/Google Pay via card), no automatic_payment_methods', async () => {
  const { calls, mod } = setup();
  const r = await mod.createJobCheckoutSession(input());
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params.payment_method_types, ['card', 'us_bank_account']);
  assert.equal('automatic_payment_methods' in calls[0].params, false);
  assert.deepEqual(calls[0].opts, { stripeAccount: ACCT });
  assert.equal(calls[0].params.mode, 'payment');
});

test('fee-on deposit: card only (wallets are card), fee line added, direct charge on the connected account', async () => {
  const { calls, mod } = setup();
  const r = await mod.createJobCheckoutSession(input({ passProcessingFee: true, checkoutMethod: 'card' }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params.payment_method_types, ['card']);
  assert.equal('automatic_payment_methods' in calls[0].params, false);
  assert.equal(calls[0].params.line_items.length, 2);
  assert.deepEqual(calls[0].opts, { stripeAccount: ACCT });
});

test('bank checkout stays bank-only', async () => {
  const { calls, mod } = setup();
  await mod.createJobCheckoutSession(input({ checkoutMethod: 'bank' }));
  assert.deepEqual(calls[0].params.payment_method_types, ['us_bank_account']);
});

test('account without ACH: falls back to card (still Apple/Google Pay), one retry', async () => {
  const { calls, mod } = setup((p) =>
    p.payment_method_types?.includes('us_bank_account')
      ? new Error('The payment method type "us_bank_account" is invalid. Please ensure the provided type is activated in your dashboard')
      : undefined
  );
  const r = await mod.createJobCheckoutSession(input());
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].params.payment_method_types, ['card']);
  assert.equal('automatic_payment_methods' in calls[1].params, false);
});

test('Link-hiding wallet_options rejected: retried without it, payment methods unchanged', async () => {
  const { calls, mod } = setup((p) => (p.wallet_options ? new Error('Received unknown parameter: wallet_options') : undefined));
  const r = await mod.createJobCheckoutSession(input());
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal('wallet_options' in calls[1].params, false);
  assert.deepEqual(calls[1].params.payment_method_types, ['card', 'us_bank_account']);
});

test('card-only list rejected: last resort lets Checkout choose methods (no types sent)', async () => {
  const { calls, mod } = setup((p) =>
    p.payment_method_types ? new Error('Invalid payment_method_types') : undefined
  );
  const r = await mod.createJobCheckoutSession(input({ passProcessingFee: true, checkoutMethod: 'card' }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal('payment_method_types' in calls[1].params, false);
  assert.equal('automatic_payment_methods' in calls[1].params, false);
});

test('bank-only failure is reported, not widened to card', async () => {
  const { calls, mod } = setup(() => new Error('us_bank_account is not enabled'));
  const r = await mod.createJobCheckoutSession(input({ checkoutMethod: 'bank' }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
});

test('source never sends automatic_payment_methods to Checkout', () => {
  const src = fs.readFileSync(path.join(root, 'lib/job-payments.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/automatic_payment_methods\s*[:=]/.test(code), false);
});
