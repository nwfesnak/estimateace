// Run: npm run test:signup-guard — signup anti-abuse (Nathan approved 2026-12-01 5:03 PM ET):
// disposable emails, per-IP signup limit, no welcome SMS for promo signups, 15-of-20
// promo alert, and no repeat free trial after account deletion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const G = await jiti.import(path.join(root, 'lib/signup-guard.ts'));
const H = await jiti.import(path.join(root, 'lib/trial-history.ts'));
const PA = await jiti.import(path.join(root, 'lib/promo-alerts.ts'));
const W = await jiti.import(path.join(root, 'lib/standard-webhook.ts'));
const P = await jiti.import(path.join(root, 'lib/account-purge.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

// ---------------------------------------------------------------------------
// 1. Disposable email domains
// ---------------------------------------------------------------------------

test('disposable domains: vendored list blocks temp-mail domains (and their subdomains), never real providers', () => {
  const raw = src('lib/disposable-email-domains.ts');
  assert.match(raw, /disposable-email-domains\/disposable-email-domains/);
  const count = raw.split('\n').filter((l) => /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(l)).length;
  assert.ok(count > 10000, `list has ${count} domains`);
  for (const e of ['x@mailinator.com', 'X@Yopmail.com', 'a@guerrillamail.com', 'b@10minutemail.com', 'c@temp-mail.org', 'd@sub.mailinator.com']) {
    assert.equal(G.isDisposableEmail(e), true, e);
  }
  for (const e of [
    'pat@gmail.com', 'pat@yahoo.com', 'pat@outlook.com', 'pat@hotmail.com', 'pat@icloud.com', 'pat@aol.com',
    'pat@comcast.net', 'pat@proton.me', 'pat@protonmail.com', 'pat@att.net', 'pat@roofing-co.com', 'admin@estimateace.com',
  ]) {
    assert.equal(G.isDisposableEmail(e), false, e);
  }
  assert.equal(G.isDisposableEmail(''), false);
  assert.equal(G.isDisposableEmail('not-an-email'), false);
  assert.match(G.DISPOSABLE_EMAIL_MESSAGE, /disposable/i);
  // Server-only: the 150 KB list is never imported by a client component.
  assert.doesNotMatch(src('app/trial/page.tsx'), /signup-guard|disposable-email-domains/);
});

// ---------------------------------------------------------------------------
// 6. Trial identity normalization — vectors computed by the SQL functions in
//    supabase/signup-abuse-guards-2026-12.sql (Postgres 17), so TS and the backfill agree.
// ---------------------------------------------------------------------------

const SQL_EMAIL_VECTORS = [
  ['J.Doe+promo@Gmail.com', 'jdoe@gmail.com', 'e52bd72bbd235cfd51dd2a53535aa58d88a5a0833267123e0d32d70d140f9808'],
  ['jdoe@googlemail.com', 'jdoe@gmail.com', 'e52bd72bbd235cfd51dd2a53535aa58d88a5a0833267123e0d32d70d140f9808'],
  [' Pat@Roofing.Example ', 'pat@roofing.example', '4c52934cb31cc3acc1a40ddee9f01c0f7aec062473ba9c97a68813cfe0d44c2e'],
  ['first.last+x@outlook.com', 'first.last@outlook.com', '2c86d9bde4c874807da14c5aaad563cf59d3ed6918cb7bfd0b1e9ee33eedf0f8'],
  ['+only@x.com', null, null],
  ['a@b@c.com', null, null],
  ['noatsign', null, null],
];
const SQL_PHONE_VECTORS = [
  ['(704) 555-0123', '+17045550123', 'f374d05757e71f002fe102ee1811236e572ba8d944f1216b8a5b8cd246c7789a'],
  ['1-704-555-0123', '+17045550123', 'f374d05757e71f002fe102ee1811236e572ba8d944f1216b8a5b8cd246c7789a'],
  ['+44 20 7946 0958', '+442079460958', 'bbc211753e68d1de7e107b9d7184690166ead7bdb0fbde22726075b4e66f2cda'],
  ['555-0123', null, null],
  ['', null, null],
];

test('trial identity keys + hashes match the SQL backfill (gmail dots/plus, +tags, E.164)', () => {
  for (const [input, key, hash] of SQL_EMAIL_VECTORS) {
    assert.equal(G.normalizeEmailIdentity(input), key, input);
    if (key) assert.equal(G.trialIdentityHash('email', key), hash, input);
  }
  for (const [input, key, hash] of SQL_PHONE_VECTORS) {
    assert.equal(G.normalizePhoneIdentity(input), key, input);
    if (key) assert.equal(G.trialIdentityHash('phone', key), hash, input);
  }
  const ids = G.trialIdentities({ email: 'J.Doe+x@gmail.com', phones: ['7045550123', '+1 (704) 555-0123', 'bad'] });
  assert.deepEqual(ids.map((i) => i.kind), ['email', 'phone']);
  assert.ok(ids.every((i) => /^[0-9a-f]{64}$/.test(i.hash)));
  const sql = src('supabase/signup-abuse-guards-2026-12.sql');
  assert.match(sql, /'ea-trial:v1:' \|\| p_kind \|\| ':' \|\| p_key/);
  assert.match(sql, /NOT APPLIED/);
  assert.match(sql, /REVOKE ALL ON public\.trial_identity_history FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /ON CONFLICT \(identity_hash\) DO NOTHING/);
  // No raw emails / phones stored.
  assert.doesNotMatch(sql, /CREATE TABLE[^;]*trial_identity_history[^;]*\bemail TEXT/);
});

test('IP hash: stable, salted, short; raw IP never appears in the bucket', () => {
  const h = G.hashIp('203.0.113.9');
  assert.equal(h, G.hashIp(' 203.0.113.9 '));
  assert.notEqual(h, G.hashIp('203.0.113.10'));
  assert.match(h, /^[0-9a-f]{32}$/);
  assert.equal(G.SIGNUP_IP_LIMIT.max, 5);
  assert.equal(G.SIGNUP_IP_LIMIT.windowSec, 3600);
  assert.equal(G.signupIpLimitPerHour({}), 5);
  assert.equal(G.signupIpLimitPerHour({ SIGNUP_IP_LIMIT_PER_HOUR: '3' }), 3);
  assert.equal(G.signupIpLimitPerHour({ SIGNUP_IP_LIMIT_PER_HOUR: 'x' }), 5);
});

// ---------------------------------------------------------------------------
// Trial history store (fake service-role client)
// ---------------------------------------------------------------------------

function historyAdmin({ rows = [], selectError = null, upsertError = null, sub = null, promos = [], user = null, profile = null } = {}) {
  const calls = { upserts: [], selects: [] };
  return {
    calls,
    auth: { admin: { getUserById: async () => ({ data: { user }, error: user ? null : { message: 'not found' } }) } },
    from(table) {
      const q = {
        _filters: {},
        select() { return q; },
        eq(k, v) { q._filters[k] = v; return q; },
        in(k, v) {
          calls.selects.push({ table, k, v });
          if (selectError) return Promise.resolve({ data: null, error: selectError });
          return Promise.resolve({ data: rows.filter((r) => v.includes(r.identity_hash)), error: null });
        },
        maybeSingle: async () => {
          if (table === 'subscriptions') return { data: sub, error: null };
          if (table === 'estimates') return { data: profile ? { profile } : null, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'promo_redemptions') return resolve({ data: promos, error: null });
          return resolve({ data: [], error: null });
        },
        upsert: async (values, opts) => {
          calls.upserts.push({ table, values, opts });
          return { error: upsertError };
        },
      };
      return q;
    },
  };
}

test('eligibility: disposable email or an email/phone that had a trial on ANOTHER account → no free trial', async () => {
  const uid = '3f6c2a1e-1111-4222-8333-944455556666';
  const other = '3f6c2a1e-2222-4222-8333-944455556666';
  const emailHash = G.trialIdentityHash('email', 'jdoe@gmail.com');
  const phoneHash = G.trialIdentityHash('phone', '+17045550123');

  assert.deepEqual(await H.checkTrialEligibility(historyAdmin(), { userId: uid, email: 'x@mailinator.com' }), {
    eligible: false,
    reason: 'disposable_email',
  });
  // Deleted account's gmail, re-used with dots / +tag.
  const a1 = historyAdmin({ rows: [{ identity_hash: emailHash, first_user_id: other }] });
  assert.deepEqual(await H.checkTrialEligibility(a1, { userId: uid, email: 'J.D.o.e+again@googlemail.com' }), {
    eligible: false,
    reason: 'prior_trial',
    matched: ['email'],
  });
  // Same phone, new email.
  const a2 = historyAdmin({ rows: [{ identity_hash: phoneHash, first_user_id: other }] });
  const phoneOnly = await H.checkTrialEligibility(a2, { userId: uid, email: 'new@roofing.example', phones: ['704.555.0123'] });
  assert.equal(phoneOnly.eligible, false);
  // Regression (Dec 2 2026): a new email whose PHONE already had a trial on another account is
  // refused, and the result says it was the phone (so the paywall can explain it).
  assert.deepEqual(phoneOnly, { eligible: false, reason: 'prior_trial', matched: ['phone'] });
  const both = historyAdmin({ rows: [{ identity_hash: emailHash, first_user_id: other }, { identity_hash: phoneHash, first_user_id: other }] });
  assert.deepEqual((await H.checkTrialEligibility(both, { userId: uid, email: 'jdoe@gmail.com', phones: ['7045550123'] })).matched, ['email', 'phone']);
  // The account that recorded it is still eligible (re-checks / retries).
  const a3 = historyAdmin({ rows: [{ identity_hash: emailHash, first_user_id: uid }] });
  assert.deepEqual(await H.checkTrialEligibility(a3, { userId: uid, email: 'jdoe@gmail.com' }), { eligible: true });
  // Unknown identity → eligible.
  assert.deepEqual(await H.checkTrialEligibility(historyAdmin(), { userId: uid, email: 'fresh@roofing.example', phones: ['7045559999'] }), { eligible: true });
  // Migration not applied / DB error → fail OPEN (trial allowed, as before).
  const missing = historyAdmin({ selectError: { code: 'PGRST205', message: "Could not find the table 'public.trial_identity_history'" } });
  assert.deepEqual(await H.checkTrialEligibility(missing, { userId: uid, email: 'jdoe@gmail.com' }), { eligible: true, unavailable: true });
});

test('record: upserts hashes only, first writer wins', async () => {
  const a = historyAdmin();
  const r = await H.recordTrialIdentities(a, { userId: 'u1', email: 'Pat+promo@Roofing.Example', phones: ['(704) 555-0123'], offer: '6mo' });
  assert.deepEqual(r, { ok: true });
  const { table, values, opts } = a.calls.upserts[0];
  assert.equal(table, 'trial_identity_history');
  assert.deepEqual(opts, { onConflict: 'identity_hash', ignoreDuplicates: true });
  assert.deepEqual(values.map((v) => v.kind), ['email', 'phone']);
  assert.equal(values[0].identity_hash, G.trialIdentityHash('email', 'pat@roofing.example'));
  const json = JSON.stringify(values);
  assert.ok(!/roofing|7045550123|555-0123/i.test(json), 'no raw email / phone stored');
  const missing = historyAdmin({ upsertError: { code: '42P01', message: 'relation "trial_identity_history" does not exist' } });
  assert.deepEqual((await H.recordTrialIdentities(missing, { userId: 'u1', email: 'a@b.example' })).missingTable, true);
});

test('purge: remembers email + phones of accounts that had a trial, BEFORE deleting anything (fixes delete + re-sign-up)', async () => {
  const uid = '3f6c2a1e-1111-4222-8333-944455556666';
  const user = { id: uid, email: 'pat@roofing.example', user_metadata: { phone: '7045550123' } };
  const promo = historyAdmin({ sub: { trial_ends_at: '2027-05-01T00:00:00Z', stripe_subscription_id: null }, promos: [{ promo: '6mo' }], user, profile: { phone: '(980) 555-0100' } });
  assert.deepEqual(await H.rememberTrialBeforePurge(promo, uid), { recorded: true });
  const vals = promo.calls.upserts[0].values;
  assert.equal(vals.length, 3, 'email + signup phone + profile phone');
  assert.ok(vals.every((v) => v.offer === '6mo' && v.first_user_id === uid));

  const never = historyAdmin({ sub: { trial_ends_at: null, stripe_subscription_id: null }, promos: [], user });
  assert.deepEqual(await H.rememberTrialBeforePurge(never, uid), { recorded: false });
  assert.equal(never.calls.upserts.length, 0);

  const card = historyAdmin({ sub: { trial_ends_at: null, stripe_subscription_id: 'sub_1' }, user });
  await H.rememberTrialBeforePurge(card, uid);
  assert.equal(card.calls.upserts[0].values[0].offer, 'card');

  // Table missing → purge continues; real DB error → purge stops (cron retries).
  const missing = historyAdmin({ sub: { trial_ends_at: '2027-01-01T00:00:00Z' }, user, upsertError: { code: '42P01', message: 'does not exist' } });
  assert.deepEqual(await H.rememberTrialBeforePurge(missing, uid), { recorded: false });
  const broken = historyAdmin({ sub: { trial_ends_at: '2027-01-01T00:00:00Z' }, user, upsertError: { code: '57014', message: 'timeout' } });
  await assert.rejects(H.rememberTrialBeforePurge(broken, uid), /timeout/);

  // purgeAccountData runs the step before any table / login delete, and stops on failure.
  const log = [];
  const admin = {
    from: (t) => ({ delete: () => ({ eq: async () => (log.push(`delete ${t}`), { error: null, count: 0 }), like: async () => (log.push(`delete ${t}`), { error: null, count: 0 }) }) }),
    auth: { admin: { deleteUser: async () => (log.push('deleteUser'), { error: null }) } },
  };
  const steps = {
    stopBilling: async () => {},
    releaseCrewSeats: async () => {},
    releasePhoneLine: async () => {},
    deleteMedia: async () => ({ removed: 0, complete: true }),
    deleteCrewLogins: async () => 0,
    rememberTrial: async () => log.push('rememberTrial'),
  };
  assert.equal((await P.purgeAccountData(admin, uid, steps)).ok, true);
  assert.equal(log[0], 'rememberTrial');
  assert.ok(log.includes('deleteUser'));
  log.length = 0;
  const failed = await P.purgeAccountData(admin, uid, { ...steps, rememberTrial: async () => { throw new Error('db down'); } });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /trial history failed: db down/);
  assert.deepEqual(log, [], 'nothing deleted');
  assert.match(src('lib/account-purge.ts'), /rememberTrial: \(uid\) => rememberTrialBeforePurge\(admin, uid\)/);
  assert.ok(P.ACCOUNT_DATA_KEPT.trial_identity_history);
  assert.ok(!P.ACCOUNT_DATA_TABLES.some((t) => t.table === 'trial_identity_history'));
});

test('trial grant paths check eligibility and record the identity (start-trial, status, checkout, webhook)', () => {
  const start = src('app/api/billing/start-trial/route.ts');
  assert.match(start, /checkTrialEligibility\(admin/);
  assert.match(start, /code: 'trial_not_available'/);
  assert.match(start, /if \(!trialEligibility\.eligible\) \{[\s\S]*?\}\s*const claim = await claimPromoSpot/);
  assert.match(start, /recordTrialIdentities\(admin/);
  assert.match(start, /trialAvailable: trialEligibility\.eligible/);
  const status = src('app/api/billing/status/route.ts');
  assert.match(status, /eligibility\.eligible \? await claimPromoSpot/);
  assert.match(status, /recordTrialIdentities\(admin/);
  assert.match(status, /if \(!trialAvailable\) cardTrialDays = null/);
  const checkout = src('app/api/billing/checkout/route.ts');
  assert.match(checkout, /cardTrialEligible = eligibility\.eligible/);
  const webhook = src('app/api/billing/webhook/route.ts');
  assert.match(webhook, /sub\.status === 'trialing' && userId[\s\S]*recordTrialForUserId/);
  const page = src('app/trial/page.tsx');
  assert.match(page, /trialJson\.code === 'trial_not_available'/);
  assert.match(src('components/SubscriptionGate.tsx'), /trialUnavailable/);
});

// ---------------------------------------------------------------------------
// 2. Per-IP limit + Supabase hook
// ---------------------------------------------------------------------------

test('signup-check route + trial page: disposable → 400, >5/hr per hashed IP → 429, checked before signUp', () => {
  const route = src('app/api/auth/signup-check/route.ts');
  assert.match(route, /isDisposableEmail\(email\)/);
  assert.match(route, /signup-check-ip:\$\{hashIp\(clientIp\(request\)\)\}/);
  assert.match(route, /status: 429/);
  const page = src('app/trial/page.tsx');
  const check = page.indexOf("fetch('/api/auth/signup-check'");
  const signUp = page.indexOf('supabase.auth.signUp(');
  assert.ok(check > 0 && check < signUp, 'pre-check runs before Supabase signUp');
});

test('before-user-created hook: Standard Webhooks signature, rejects disposable + per-IP flood, crew always allowed', () => {
  const secretBytes = Buffer.from('test-secret-bytes-0123456789');
  const secret = `v1,whsec_${secretBytes.toString('base64')}`;
  const body = JSON.stringify({ metadata: { ip_address: '203.0.113.9' }, user: { email: 'a@b.example' } });
  const id = 'msg_1';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', secretBytes).update(`${id}.${ts}.${body}`).digest('base64');
  const headers = (h) => ({ get: (k) => h[k] ?? null });
  assert.deepEqual(W.verifyStandardWebhook(secret, headers({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` }), body), { ok: true });
  assert.deepEqual(W.verifyStandardWebhook(secret, headers({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,bad v1,${sig}` }), body), { ok: true });
  assert.equal(W.verifyStandardWebhook(secret, headers({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': 'v1,bad' }), body).ok, false);
  assert.deepEqual(W.verifyStandardWebhook(secret, headers({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` }), body + ' '), { ok: false, error: 'signature mismatch' });
  const old = String(Number(ts) - 3600);
  assert.equal(W.verifyStandardWebhook(secret, headers({ 'webhook-id': id, 'webhook-timestamp': old, 'webhook-signature': `v1,${sig}` }), body).ok, false);
  assert.equal(W.verifyStandardWebhook('', headers({}), body).ok, false);

  const hook = src('app/api/auth/hooks/before-user-created/route.ts');
  assert.match(hook, /SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET/);
  assert.match(hook, /is_crew === true\) return NextResponse\.json\(\{\}\)/);
  assert.match(hook, /isDisposableEmail\(user\.email\)/);
  assert.match(hook, /signup-ip:\$\{hashIp\(ip\)\}/);
  assert.match(hook, /http_code: 429/);
  assert.match(hook, /status: 503/);
  assert.match(hook, /Hook not configured/);
  assert.doesNotMatch(hook, /allowing/);
  assert.doesNotMatch(hook, /fail open/);
});

// ---------------------------------------------------------------------------
// 4. 15-of-20 promo alert
// ---------------------------------------------------------------------------

function alertAdmin() {
  const rows = new Set();
  const inserts = [];
  return {
    inserts,
    from: (table) => ({
      insert: async (row) => {
        inserts.push({ table, row });
        const key = `${row.promo}:${row.threshold}`;
        if (rows.has(key)) return { error: { code: '23505', message: 'duplicate key' } };
        rows.add(key);
        return { error: null };
      },
    }),
  };
}

test('promo alert: emails the owner once when 15 of 20 spots are claimed (idempotent, parallel-safe)', async () => {
  assert.equal(PA.promoAlertThreshold({}), 15);
  assert.equal(PA.promoAlertThreshold({ PROMO_ALERT_THRESHOLD: '18' }), 18);
  const admin = alertAdmin();
  const sent = [];
  const deps = { env: {}, recipients: () => ['owner@example.test', 'admin@example.test'], send: async (to, subject, text) => (sent.push({ to, subject, text }), { ok: true }) };
  assert.deepEqual(await PA.maybeSendPromoThresholdAlert(admin, { promo: '6mo', claimed: 14, limit: 20 }, deps), { sent: false, skipped: 'below threshold' });
  assert.equal(admin.inserts.length, 0);
  const results = await Promise.all([15, 15, 16].map((claimed) => PA.maybeSendPromoThresholdAlert(admin, { promo: '6mo', claimed, limit: 20 }, deps)));
  assert.equal(results.filter((r) => r.sent).length, 1);
  assert.equal(results.filter((r) => r.skipped === 'already sent').length, 2);
  assert.equal(sent.length, 2, 'one email per owner address, once');
  assert.equal(sent[0].subject, 'EstimateAce: 15 of 20 6-month free promo spots claimed');
  assert.match(sent[0].text, /5 left/);
  assert.deepEqual(admin.inserts[0], { table: 'promo_threshold_alerts', row: { promo: '6mo', threshold: 15, claimed_at_send: 15 } });
  // Marker table missing → nothing sent.
  const broken = { from: () => ({ insert: async () => ({ error: { code: '42P01', message: 'relation does not exist' } }) }) };
  const r = await PA.maybeSendPromoThresholdAlert(broken, { promo: '6mo', claimed: 15, limit: 20 }, deps);
  assert.equal(r.sent, false);
  assert.equal(sent.length, 2);
  // Wired into both trial-start paths, only for a NEW claim.
  assert.match(src('app/api/billing/start-trial/route.ts'), /if \(!claim\.already\) \{[\s\S]*maybeSendPromoThresholdAlert/);
  assert.match(src('app/api/billing/status/route.ts'), /if \(!claim\.already\) \{[\s\S]*maybeSendPromoThresholdAlert/);
  assert.match(src('lib/promo-alerts.ts'), /getOwnerAlertEmails\(\)/);
});

// ---------------------------------------------------------------------------
// 6-month promo refused for a repeat phone/email: the paywall must explain it
// ---------------------------------------------------------------------------

test('trialBlockedCopy: names the matched identity, mentions no card/charge, offers support, never names another account', () => {
  const phone = G.trialBlockedCopy('prior_trial', ['phone'], '6-month');
  assert.equal(phone.title, 'Free trial not available');
  assert.match(phone.message, /6-month trial wasn't started/);
  assert.match(phone.message, /this phone number has already been used/);
  assert.match(phone.message, /email support/);
  assert.match(phone.message, /nothing was charged/);
  assert.match(G.trialBlockedCopy('prior_trial', ['email'], '6-month').message, /this email has already been used/);
  assert.match(G.trialBlockedCopy('prior_trial', ['email', 'phone']).message, /email and phone number have already been used/);
  assert.match(G.trialBlockedCopy('prior_trial', null).message, /email or phone number has already been used/);
  assert.match(G.trialBlockedCopy('disposable_email', null, '6-month').message, /disposable email/);
});

test('promo=6mo refused (prior trial): status route returns trialBlock, page passes it, gate explains it instead of a bare Subscribe screen', () => {
  const status = src('app/api/billing/status/route.ts');
  assert.match(status, /trialBlock = \{ reason: eligibility\.reason, matched: eligibility\.matched, offer: freeOffer \}/);
  assert.match(status, /\.\.\.\(!trialAvailable && trialBlock \? \{ trialBlock \} : \{\}\)/);
  const page = src('app/page.tsx');
  assert.match(page, /setBillingTrialBlock\(data\.trialAvailable === false && data\.trialBlock \? data\.trialBlock : null\)/);
  assert.match(page, /trialBlock=\{billingTrialBlock\}/);
  const gate = src('components/SubscriptionGate.tsx');
  assert.match(gate, /trialBlockedCopy\(trialBlock\?\.reason, trialBlock\?\.matched/);
  assert.match(gate, /blocked\s*\? blocked\.title/);
  assert.match(gate, /Free trial not available on my account/);
  const start = src('app/api/billing/start-trial/route.ts');
  assert.match(start, /matched: trialEligibility\.matched/);
  // The sign-up form no longer promises an unconditional trial in the confirm-email path.
  assert.match(src('app/trial/page.tsx'), /unless this email or phone number has already used an EstimateAce free trial/);
});
