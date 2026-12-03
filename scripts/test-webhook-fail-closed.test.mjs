// Run: node --test scripts/test-webhook-fail-closed.test.mjs
// Webhooks and hooks must fail closed: missing signing secret → 503, no side effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const src = (p) => readFileSync(path.join(root, p), 'utf8');

async function withEnv(key, value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, key);
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return await fn();
  } finally {
    if (had) process.env[key] = prev;
    else delete process.env[key];
  }
}

function post(url, body = '{"healthcheck":true}', headers = {}) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

test('resend inbound: 503 and no processing when RESEND_WEBHOOK_SECRET is missing', async () => {
  const { POST } = await jiti.import(path.join(root, 'app/api/webhooks/resend/inbound/route.ts'));
  await withEnv('RESEND_WEBHOOK_SECRET', undefined, async () => {
    const res = await POST(post('https://app.estimateace.com/api/webhooks/resend/inbound', JSON.stringify({
      type: 'email.received',
      data: { from: 'nobody@example.test', to: ['u@example.test'] },
    })));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.match(String(body.error || ''), /not configured/i);
  });
});

test('resend inbound: 401 for an unsigned call when the secret is set', async () => {
  const { POST } = await jiti.import(path.join(root, 'app/api/webhooks/resend/inbound/route.ts'));
  await withEnv('RESEND_WEBHOOK_SECRET', 'whsec_dGVzdC1zZWNyZXQtYnl0ZXMtMDEyMzQ1Njc4OQ', async () => {
    const res = await POST(post('https://app.estimateace.com/api/webhooks/resend/inbound'));
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.match(String(body.error || ''), /signature/i);
  });
});

test('before-user-created hook: 503 and no allow when the hook secret is missing', async () => {
  const { POST } = await jiti.import(path.join(root, 'app/api/auth/hooks/before-user-created/route.ts'));
  await withEnv('SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET', undefined, async () => {
    const res = await POST(post(
      'https://app.estimateace.com/api/auth/hooks/before-user-created',
      JSON.stringify({ user: { email: 'new@example.test' } }),
    ));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error?.http_code, 503);
    assert.match(String(body.error?.message || ''), /not configured/i);
  });
});

test('before-user-created hook: 401 for an unsigned call when the secret is set', async () => {
  const { POST } = await jiti.import(path.join(root, 'app/api/auth/hooks/before-user-created/route.ts'));
  await withEnv('SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET', 'v1,whsec_dGVzdC1zZWNyZXQtYnl0ZXMtMDEyMzQ1Njc4OQ', async () => {
    const res = await POST(post(
      'https://app.estimateace.com/api/auth/hooks/before-user-created',
      JSON.stringify({ user: { email: 'new@example.test' } }),
    ));
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error?.http_code, 401);
  });
});

test('Stripe, Twilio, and cron routes already fail closed (503) when their secret is missing', () => {
  const billing = src('app/api/billing/webhook/route.ts');
  assert.match(billing, /STRIPE_WEBHOOK_SECRET/);
  assert.match(billing, /status: 503/);
  assert.doesNotMatch(billing, /accepting unsigned/);

  const connect = src('app/api/payments/connect/webhook/route.ts');
  assert.match(connect, /STRIPE_CONNECT_WEBHOOK_SECRET/);
  assert.match(connect, /STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET/);
  assert.match(connect, /status: 503/);

  const twilio = src('lib/twilio-webhook-auth.ts');
  assert.match(twilio, /no Twilio auth token configured; rejecting webhook/);
  assert.match(twilio, /status: 503/);

  const inbound = src('app/api/sms/inbound/route.ts');
  assert.match(inbound, /status: 503/);

  const cron = src('lib/inactivity-digest-cron.ts');
  assert.match(cron, /CRON_SECRET is not configured/);
  assert.match(cron, /status: 503/);
});
