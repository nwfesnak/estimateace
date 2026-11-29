// Run: npm run test:inactivity-digest — 30-day inactivity admin digest (no deletion).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const D = await jiti.import(path.join(root, 'lib/inactivity-digest.ts'));
const R = await jiti.import(path.join(root, 'lib/inactivity-digest-runner.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const DAY = 86400000;
const NOW = new Date('2026-12-31T15:00:00Z');
const ago = (d) => new Date(NOW.getTime() - d * DAY).toISOString();
const UID = 'aaaaaaaa-1111-4111-8111-111111111111';
const UID2 = 'bbbbbbbb-2222-4222-8222-222222222222';

const cand = (inactive, over = {}) => ({
  user_id: UID,
  email: 'pat@example.com',
  full_name: 'Pat Example',
  company: 'Example Roofing LLC',
  last_active_at: ago(inactive),
  ...over,
});

test('selects only accounts that newly crossed 30 days', () => {
  const reported = [];
  assert.equal(D.selectNewDigestAccounts([cand(29)], reported, NOW).length, 0);
  const fresh = D.selectNewDigestAccounts([cand(30), cand(45, { user_id: UID2, email: 'alex@example.com' })], reported, NOW);
  assert.equal(fresh.length, 2);
  // Already reported for this same last-active streak → skip.
  const again = D.selectNewDigestAccounts(
    [cand(30)],
    [{ user_id: UID, last_active_at: ago(30) }],
    NOW
  );
  assert.equal(again.length, 0);
});

test('a new inactivity streak after activity is reported again', () => {
  const previous = { user_id: UID, last_active_at: ago(60) };
  const fresh = D.selectNewDigestAccounts([cand(31)], [previous], NOW);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].last_active_at, ago(31));
});

test('invalid or missing last_active is skipped', () => {
  assert.equal(D.selectNewDigestAccounts([cand(40, { last_active_at: 'not-a-date' })], [], NOW).length, 0);
  assert.equal(D.selectNewDigestAccounts([cand(40, { user_id: '' })], [], NOW).length, 0);
});

function fakeDeps({ candidates = [], reported = [], sendOk = true } = {}) {
  const calls = [];
  const rows = [...reported];
  return {
    calls,
    rows,
    deps: {
      now: () => NOW,
      listCandidates: async () => candidates,
      listReported: async () => [...rows],
      sendDigest: async (recipients, mail, key) => {
        calls.push(['send', recipients.slice(), mail.subject, key]);
        return sendOk ? { ok: true, id: 'em_digest' } : { ok: false, error: 'resend down' };
      },
      recordReported: async (accounts, emailId, at) => {
        calls.push(['record', accounts.map((a) => a.user_id), emailId]);
        for (const a of accounts) rows.push({ user_id: a.user_id, last_active_at: a.last_active_at, reported_at: at });
      },
    },
  };
}

test('runner: silent when nobody is new', async () => {
  const f = fakeDeps({ candidates: [cand(29)] });
  const r = await R.runInactivityDigest(f.deps, { dryRun: false });
  assert.equal(r.newAccounts, 0);
  assert.equal(r.sent, false);
  assert.deepEqual(f.calls, []);
});

test('runner: dry-run plans but never sends or writes', async () => {
  const f = fakeDeps({ candidates: [cand(32)] });
  const r = await R.runInactivityDigest(f.deps, { dryRun: true });
  assert.equal(r.newAccounts, 1);
  assert.equal(r.sent, false);
  assert.deepEqual(f.calls, []);
});

test('runner: sends once, records, and is idempotent on the next run', async () => {
  const f = fakeDeps({ candidates: [cand(32)] });
  const r1 = await R.runInactivityDigest(f.deps, { dryRun: false });
  assert.equal(r1.sent, true);
  assert.equal(r1.newAccounts, 1);
  assert.equal(f.calls[0][0], 'send');
  assert.deepEqual(f.calls[0][1], ['admin@estimateace.com', 'nwfesnak@gmail.com']);
  assert.match(f.calls[0][2], /1 account newly inactive/);
  const r2 = await R.runInactivityDigest(f.deps, { dryRun: false });
  assert.equal(r2.sent, false);
  assert.equal(r2.newAccounts, 0);
  assert.equal(f.calls.filter((c) => c[0] === 'send').length, 1);
  assert.equal(f.calls.filter((c) => c[0] === 'record').length, 1);
});

test('runner: failed send is not recorded and is retried', async () => {
  const f = fakeDeps({ candidates: [cand(32)], sendOk: false });
  const r1 = await R.runInactivityDigest(f.deps, { dryRun: false });
  assert.equal(r1.sent, false);
  assert.match(r1.errors[0], /resend down/);
  assert.ok(!f.calls.some((c) => c[0] === 'record'));
  f.deps.sendDigest = async (recipients, mail, key) => {
    f.calls.push(['send', recipients.slice(), mail.subject, key]);
    return { ok: true, id: 'em_retry' };
  };
  const r2 = await R.runInactivityDigest(f.deps, { dryRun: false });
  assert.equal(r2.sent, true);
  assert.ok(f.calls.some((c) => c[0] === 'record'));
});

test('email copy: fake data, last-active date, no-deletion wording, no scripts', () => {
  const mail = D.buildInactivityDigestEmail(
    [
      {
        user_id: UID,
        email: 'jane.example@example.com',
        full_name: 'Jane Example',
        company: 'Example Roofing LLC',
        last_active_at: '2026-10-15T16:00:00Z',
      },
    ],
    NOW
  );
  assert.match(mail.subject, /1 account newly inactive for over 30 days/);
  assert.match(mail.text, /Jane Example/);
  assert.match(mail.text, /Example Roofing LLC/);
  assert.match(mail.text, /jane\.example@example\.com/);
  assert.match(mail.text, /October 15, 2026/);
  assert.match(mail.text, /No accounts were deleted/);
  assert.match(mail.html, /Jane Example/);
  assert.match(mail.html, /Example Roofing LLC/);
  assert.match(mail.html, /jane\.example@example\.com/);
  assert.ok(!/<script/i.test(mail.html));
  const escaped = D.buildInactivityDigestEmail(
    [{ user_id: UID, email: 'a@example.com', full_name: '<script>x</script>', company: 'A&B', last_active_at: ago(40) }],
    NOW
  );
  assert.match(escaped.html, /&lt;script&gt;/);
  assert.ok(!escaped.html.includes('<script>x</script>'));
});

test('cron wiring: CRON_SECRET, no deletion, migration not auto-applied, vercel schedule once a day', () => {
  const route = src('app/api/cron/inactivity-digest/route.ts');
  const legacy = src('app/api/cron/trial-inactivity/route.ts');
  const cron = src('lib/inactivity-digest-cron.ts');
  for (const s of [route, legacy, cron]) {
    assert.doesNotMatch(s, /runTrialInactivity|deleteAccount|purgeClosedAccount|sendExport|sendWarning/);
  }
  assert.match(cron, /timingSafeEqual/);
  assert.match(cron, /Run supabase\/inactivity-digest-2026-11\.sql first/);
  assert.match(legacy, /handleInactivityDigestCron/);
  const vercel = JSON.parse(src('vercel.json'));
  const digest = vercel.crons.filter((c) => c.path === '/api/cron/inactivity-digest');
  assert.equal(digest.length, 1);
  assert.equal(digest[0].schedule, '0 15 * * *');
  assert.ok(!vercel.crons.some((c) => c.path === '/api/cron/trial-inactivity'));
  const sql = src('supabase/inactivity-digest-2026-11.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.inactivity_digest_log/);
  assert.match(sql, /UNIQUE \(user_id, last_active_at\)/);
  assert.match(sql, /REVOKE ALL ON public\.inactivity_digest_log FROM anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.inactivity_digest_candidates/);
  assert.match(sql, /NOT applied automatically/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM/);
  const deps = src('lib/inactivity-digest-deps.ts');
  assert.match(deps, /idempotencyKey: `\$\{idempotencyKey\}\/\$\{to\}`/);
  assert.doesNotMatch(deps, /delete\(|purgeClosedAccount|auth\.admin\.deleteUser/);
});

test('product copy no longer says inactive accounts are deleted', () => {
  assert.doesNotMatch(src('app/trial/page.tsx'), /trial account deleted|TRIAL_INACTIVITY_NOTICE/);
  assert.match(src('app/terms/page.tsx'), /id="trial-inactivity"/);
  assert.match(src('app/terms/page.tsx'), /We do not delete your account or your data just because you have not signed in/);
  assert.match(src('app/privacy/page.tsx'), /we do not delete your account or your data solely because the/);
  assert.doesNotMatch(src('lib/marketing-knowledge.ts'), /unpaid trial account is deleted/);
});
