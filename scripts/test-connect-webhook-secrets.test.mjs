// /api/payments/connect/webhook may have two Stripe endpoints on the same URL
// (existing "Your account" + a new "Events on Connected accounts" one). Accept
// either signing secret; 503 only when neither is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';
import Stripe from 'stripe';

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

const { connectWebhookSecrets, constructConnectWebhookEvent, CONNECT_WEBHOOK_SECRET_ENVS } =
  loadTsModule('lib/stripe-connect-webhook.ts');

const PLATFORM = 'whsec_platform_endpoint_secret_aaaa';
const ACCOUNTS = 'whsec_connected_accounts_secret_bbbb';
const stripe = new Stripe('sk_test_placeholder', { typescript: false });

function signedEvent(secret, type = 'account.updated', account) {
  const payload = JSON.stringify({
    id: 'evt_test_1',
    object: 'event',
    type,
    account,
    data: { object: { id: 'acct_1', object: 'account' } },
  });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  return { payload, signature };
}

test('connectWebhookSecrets: ignores blanks, keeps unique values in env order', () => {
  assert.deepEqual(CONNECT_WEBHOOK_SECRET_ENVS, [
    'STRIPE_CONNECT_WEBHOOK_SECRET',
    'STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET',
  ]);
  assert.deepEqual(connectWebhookSecrets({}), []);
  assert.deepEqual(connectWebhookSecrets({ STRIPE_CONNECT_WEBHOOK_SECRET: '  ', STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: '' }), []);
  assert.deepEqual(connectWebhookSecrets({ STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM }), [PLATFORM]);
  assert.deepEqual(
    connectWebhookSecrets({ STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: `  ${ACCOUNTS}  ` }),
    [ACCOUNTS]
  );
  assert.deepEqual(
    connectWebhookSecrets({
      STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM,
      STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: ACCOUNTS,
    }),
    [PLATFORM, ACCOUNTS]
  );
  // Same value in both vars: try it once
  assert.deepEqual(
    connectWebhookSecrets({
      STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM,
      STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: PLATFORM,
    }),
    [PLATFORM]
  );
});

test('constructConnectWebhookEvent: 503-style not_configured when neither secret is set', () => {
  const { payload, signature } = signedEvent(PLATFORM);
  const r = constructConnectWebhookEvent(stripe, payload, signature, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_configured');
});

test('constructConnectWebhookEvent: accepts the existing platform secret alone', () => {
  const { payload, signature } = signedEvent(PLATFORM);
  const r = constructConnectWebhookEvent(stripe, payload, signature, {
    STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM,
  });
  assert.equal(r.ok, true);
  assert.equal(r.event.id, 'evt_test_1');
  assert.equal(r.event.type, 'account.updated');
});

test('constructConnectWebhookEvent: accepts the Connected-accounts secret alone', () => {
  const { payload, signature } = signedEvent(ACCOUNTS, 'checkout.session.completed', 'acct_1UgXEBAGFvhBpsnX');
  const r = constructConnectWebhookEvent(stripe, payload, signature, {
    STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: ACCOUNTS,
  });
  assert.equal(r.ok, true);
  assert.equal(r.event.type, 'checkout.session.completed');
  assert.equal(r.event.account, 'acct_1UgXEBAGFvhBpsnX');
});

test('constructConnectWebhookEvent: both secrets set — first or second may verify', () => {
  const env = {
    STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM,
    STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: ACCOUNTS,
  };
  const plat = signedEvent(PLATFORM);
  const acc = signedEvent(ACCOUNTS, 'checkout.session.completed', 'acct_connected');
  const a = constructConnectWebhookEvent(stripe, plat.payload, plat.signature, env);
  const b = constructConnectWebhookEvent(stripe, acc.payload, acc.signature, env);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.event.account, 'acct_connected');
});

test('constructConnectWebhookEvent: both set but signature matches neither → invalid_signature', () => {
  const { payload, signature } = signedEvent('whsec_some_other_secret_cccc');
  const r = constructConnectWebhookEvent(stripe, payload, signature, {
    STRIPE_CONNECT_WEBHOOK_SECRET: PLATFORM,
    STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET: ACCOUNTS,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid_signature');
  assert.match(String(r.error || ''), /signature/i);
});

test('Connect webhook route uses both secrets and 503s only when neither is set', () => {
  const s = fs.readFileSync(path.join(root, 'app/api/payments/connect/webhook/route.ts'), 'utf8');
  assert.match(s, /constructConnectWebhookEvent/);
  assert.match(s, /connectWebhookSecrets/);
  assert.match(s, /STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET/);
  assert.match(s, /STRIPE_CONNECT_WEBHOOK_SECRET/);
  assert.match(s, /status: 503/);
  // Does not require the original secret specifically — either one is enough
  assert.doesNotMatch(
    s,
    /const secret = \(process\.env\.STRIPE_CONNECT_WEBHOOK_SECRET \|\| ''\)\.trim\(\);\s*if \(!stripe \|\| !secret\)/
  );
});
