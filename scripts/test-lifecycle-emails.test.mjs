// Run: npm run test:lifecycle-emails — day-1 nudge / day-3 tip (eligibility, skip-after-send,
// opt-out, dry-run, idempotency, no-backfill, copy rules, unsubscribe token + route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CLIENT_ACTION_SECRET = 'test-secret-for-lifecycle';
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const L = await jiti.import(path.join(root, 'lib/lifecycle-emails.ts'));
const R = await jiti.import(path.join(root, 'lib/lifecycle-emails-runner.ts'));
const T = await jiti.import(path.join(root, 'lib/lifecycle-unsubscribe-token.ts'));
const O = await jiti.import(path.join(root, 'lib/lifecycle-optout.ts'));
const CT = await jiti.import(path.join(root, 'lib/client-action-token.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const HOUR = 3600000;
const NOW = new Date('2026-12-20T15:00:00Z');
const START = new Date('2026-12-10T00:00:00Z');
const ageH = (h) => new Date(NOW.getTime() - h * HOUR).toISOString();
const U1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const U2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const U3 = 'cccccccc-3333-4333-8333-333333333333';

const cand = (hours, over = {}) => ({
  user_id: U1,
  email: 'pat@example.com',
  full_name: 'Pat Example',
  company: 'Example Roofing LLC',
  created_at: ageH(hours),
  first_document_sent_at: null,
  lifecycle_opted_out_at: null,
  ...over,
});

// ---- eligibility ----------------------------------------------------------
test('day-1 window: due from 24h, not before', () => {
  assert.equal(L.dueLifecycleKind(cand(23), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(24), NOW, START), 'day1_first_estimate');
  assert.equal(L.dueLifecycleKind(cand(71), NOW, START), 'day1_first_estimate');
});

test('day-3 window: due from 72h until 120h, then nothing', () => {
  assert.equal(L.dueLifecycleKind(cand(72), NOW, START), 'day3_tip');
  assert.equal(L.dueLifecycleKind(cand(119), NOW, START), 'day3_tip');
  assert.equal(L.dueLifecycleKind(cand(120), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(400), NOW, START), null);
});

test('skip-after-send: an account that sent any document gets neither email', () => {
  const sent = { first_document_sent_at: ageH(2) };
  assert.equal(L.dueLifecycleKind(cand(30, sent), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(80, sent), NOW, START), null);
});

test('opt-out: an opted-out account gets neither email', () => {
  const out = { lifecycle_opted_out_at: ageH(1) };
  assert.equal(L.dueLifecycleKind(cand(30, out), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(80, out), NOW, START), null);
});

test('no-backfill: accounts created before the start date are never emailed', () => {
  const before = { created_at: new Date(START.getTime() - HOUR).toISOString() };
  // created 1h before START => ~ 241h old; also try an old-but-in-window clock
  const startLater = new Date(NOW.getTime() - 20 * HOUR);
  assert.equal(L.dueLifecycleKind(cand(30), NOW, startLater), null, '30h-old account predates a start 20h ago');
  assert.equal(L.dueLifecycleKind(cand(10, before), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(30, { created_at: START.toISOString() }), new Date(START.getTime() + 30 * HOUR), START), 'day1_first_estimate');
});

test('no-backfill: missing or invalid start date makes nobody eligible', () => {
  assert.equal(L.lifecycleStartAtFromEnv(undefined), null);
  assert.equal(L.lifecycleStartAtFromEnv(''), null);
  assert.equal(L.lifecycleStartAtFromEnv('not a date'), null);
  assert.equal(L.dueLifecycleKind(cand(30), NOW, null), null);
  assert.equal(L.lifecycleStartAtFromEnv('2026-12-10T00:00:00Z').toISOString(), '2026-12-10T00:00:00.000Z');
});

test('bad rows are skipped: no email, bad email, bad date, no id', () => {
  assert.equal(L.dueLifecycleKind(cand(30, { email: null }), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(30, { email: 'nope' }), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(30, { created_at: 'x' }), NOW, START), null);
  assert.equal(L.dueLifecycleKind(cand(30, { user_id: '' }), NOW, START), null);
});

test('mode is dry-run unless exactly "send"', () => {
  for (const v of [undefined, '', 'true', 'on', '1', 'yes', 'sending', 'dry-run']) {
    assert.equal(L.lifecycleModeFromEnv(v), 'dry-run', String(v));
  }
  assert.equal(L.lifecycleModeFromEnv('send'), 'send');
  assert.equal(L.lifecycleModeFromEnv(' SEND '), 'send');
});

test('select: already-logged (user, kind) is not planned again; one email per user', () => {
  const log = [{ user_id: U1, kind: 'day1_first_estimate' }];
  assert.equal(L.selectLifecycleSends([cand(30)], log, NOW, START).length, 0);
  // day-1 logged, but day-3 is still due later
  assert.equal(L.selectLifecycleSends([cand(80)], log, NOW, START)[0].kind, 'day3_tip');
  // duplicate candidate rows collapse
  assert.equal(L.selectLifecycleSends([cand(30), cand(30)], [], NOW, START).length, 1);
});

// ---- runner ---------------------------------------------------------------
function fakeDeps({ candidates = [], log = [], sendOk = true, fresh } = {}) {
  const calls = [];
  const rows = [...log];
  return {
    calls,
    rows,
    deps: {
      now: () => NOW,
      listCandidates: async () => candidates,
      listLog: async () => [...rows],
      recheck: async (id) => (fresh ? fresh(id) : { optedOut: false, sentDocument: false }),
      claim: async (id, kind) => {
        if (rows.some((r) => r.user_id === id && r.kind === kind)) return 'already';
        rows.push({ user_id: id, kind });
        calls.push(['claim', id, kind]);
        return 'claimed';
      },
      send: async (to, mail, key) => {
        calls.push(['send', to, mail.subject, key]);
        return sendOk ? { ok: true, id: 'em_1' } : { ok: false, error: 'resend down' };
      },
      recordResult: async (id, kind, res) => {
        calls.push(['record', id, kind, res.ok]);
      },
    },
  };
}

test('runner dry-run: plans but never claims, sends, or writes', async () => {
  const f = fakeDeps({ candidates: [cand(30)] });
  const r = await R.runLifecycleEmails(f.deps, { mode: 'dry-run', startAt: START });
  assert.equal(r.mode, 'dry-run');
  assert.equal(r.planned, 1);
  assert.equal(r.sent, 0);
  assert.deepEqual(r.plan, [{ user: 'aaaaaaaa', kind: 'day1_first_estimate' }]);
  assert.deepEqual(f.calls, []);
  assert.equal(JSON.stringify(r).includes('example.com'), false, 'report never contains an email address');
});

test('runner send: sends once, then a second run sends nothing (idempotent)', async () => {
  const f = fakeDeps({ candidates: [cand(30)] });
  const r1 = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r1.sent, 1);
  assert.deepEqual(f.calls.map((c) => c[0]), ['claim', 'send', 'record']);
  assert.equal(f.calls[1][1], 'pat@example.com');
  assert.equal(f.calls[1][3], `lifecycle/day1_first_estimate/${U1}`);
  const r2 = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r2.sent, 0);
  assert.equal(r2.planned, 0);
  assert.equal(f.calls.filter((c) => c[0] === 'send').length, 1);
});

test('runner send: a lost claim race (another run got it) does not send', async () => {
  const f = fakeDeps({ candidates: [cand(30)] });
  f.deps.claim = async () => 'already';
  const r = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r.sent, 0);
  assert.equal(r.skipped, 1);
  assert.equal(f.calls.filter((c) => c[0] === 'send').length, 0);
});

test('runner send: claim unavailable (e.g. table missing) fails closed', async () => {
  const f = fakeDeps({ candidates: [cand(30)] });
  f.deps.claim = async () => 'unavailable';
  const r = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r.sent, 0);
  assert.equal(f.calls.filter((c) => c[0] === 'send').length, 0);
});

test('runner send: opt-out or first send that happened after the list was read is honoured', async () => {
  for (const fresh of [{ optedOut: true, sentDocument: false }, { optedOut: false, sentDocument: true }, null]) {
    const f = fakeDeps({ candidates: [cand(30)], fresh: () => fresh });
    const r = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
    assert.equal(r.sent, 0);
    assert.equal(r.skipped, 1);
    assert.deepEqual(f.calls, []);
  }
});

test('runner send: skip-after-send and opt-out candidates never reach send', async () => {
  const f = fakeDeps({
    candidates: [
      cand(30, { first_document_sent_at: ageH(3) }),
      cand(30, { user_id: U2, email: 'b@example.com', lifecycle_opted_out_at: ageH(3) }),
      cand(30, { user_id: U3, email: 'c@example.com' }),
    ],
  });
  const r = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r.sent, 1);
  assert.equal(f.calls.find((c) => c[0] === 'send')[1], 'c@example.com');
});

test('runner no-backfill: old accounts and missing start date send nothing, even in send mode', async () => {
  const old = fakeDeps({ candidates: [cand(30, { created_at: new Date(START.getTime() - 5 * 24 * HOUR).toISOString() })] });
  assert.equal((await R.runLifecycleEmails(old.deps, { mode: 'send', startAt: START })).sent, 0);
  const noStart = fakeDeps({ candidates: [cand(30)] });
  const r = await R.runLifecycleEmails(noStart.deps, { mode: 'send', startAt: null });
  assert.equal(r.sent, 0);
  assert.equal(r.startAtConfigured, false);
  assert.deepEqual(noStart.calls, []);
});

test('runner: failed send is recorded as failed and not retried', async () => {
  const f = fakeDeps({ candidates: [cand(30)], sendOk: false });
  const r1 = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r1.failed, 1);
  assert.match(r1.errors[0], /resend down/);
  assert.deepEqual(f.calls.at(-1), ['record', U1, 'day1_first_estimate', false]);
  const r2 = await R.runLifecycleEmails(f.deps, { mode: 'send', startAt: START });
  assert.equal(r2.planned, 0);
  assert.equal(f.calls.filter((c) => c[0] === 'send').length, 1);
});

test('runner: per-run cap', async () => {
  const many = Array.from({ length: 130 }, (_, i) =>
    cand(30, { user_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, email: `u${i}@example.com` })
  );
  const f = fakeDeps({ candidates: many });
  const r = await R.runLifecycleEmails(f.deps, { mode: 'dry-run', startAt: START });
  assert.equal(r.planned, L.LIFECYCLE_POLICY.maxPerRun);
  assert.equal(r.capped, true);
});

// ---- copy -----------------------------------------------------------------
test('copy rules: invoices not PDF, no promo/trial talk, unsubscribe link, from EstimateAce', () => {
  for (const kind of L.LIFECYCLE_KINDS) {
    const m = L.buildLifecycleEmail(kind, { name: 'Pat Example', userId: U1, appUrl: 'https://app.estimateace.com' });
    const all = `${m.subject}\n${m.text}\n${m.html}`;
    assert.doesNotMatch(all, /pdf/i, kind);
    assert.doesNotMatch(all, /promo|free|trial|spots?|6[ -]?months?|180|\$\d|per month|after (the|your)/i, kind);
    assert.match(m.text, /Unsubscribe: https:\/\/app\.estimateace\.com\/api\/lifecycle\/unsubscribe\?t=/);
    assert.match(m.html, /href="https:\/\/app\.estimateace\.com\/api\/lifecycle\/unsubscribe\?t=/);
    assert.match(m.text, /^Hi Pat,/);
    assert.match(m.text, /The EstimateAce team/);
    assert.ok(m.subject.length < 80);
  }
  assert.match(L.buildLifecycleEmail('day3_tip', { userId: U1 }).text, /invoice/i);
  assert.match(L.buildLifecycleEmail('day1_first_estimate', { name: '', userId: U1 }).text, /^Hi there,/);
  assert.equal(L.LIFECYCLE_POLICY.from, 'EstimateAce <admin@estimateace.com>');
});

test('copy: HTML and text footers include the EstimateAce postal address; home-address city is absent', () => {
  const address = '631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117';
  const homeCity = ['Law', 'ton'].join('');
  for (const kind of L.LIFECYCLE_KINDS) {
    const m = L.buildLifecycleEmail(kind, { name: 'Pat Example', userId: U1, appUrl: 'https://app.estimateace.com' });
    assert.match(m.text, /EstimateAce\n631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
    assert.match(m.html, /EstimateAce<br>631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
    assert.match(m.text, new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(m.html, new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(m.text + m.html, new RegExp(homeCity, 'i'));
  }
});

test('copy: user-supplied name is HTML-escaped', () => {
  const m = L.buildLifecycleEmail('day1_first_estimate', { name: '<script>alert(1)</script>', userId: U1 });
  assert.doesNotMatch(m.html, /<script>/);
});

// ---- unsubscribe token + opt-out ----------------------------------------------
test('unsubscribe token: round-trips, rejects tampering, junk, and client-link tokens', () => {
  const t = T.createLifecycleUnsubscribeToken(U1);
  assert.deepEqual(T.verifyLifecycleUnsubscribeToken(t), { ok: true, userId: U1 });
  const [d, s] = t.split('.');
  const other = T.createLifecycleUnsubscribeToken(U2).split('.')[0];
  assert.equal(T.verifyLifecycleUnsubscribeToken(`${other}.${s}`).ok, false, 'swap id, keep signature');
  assert.equal(T.verifyLifecycleUnsubscribeToken(`${d}.${s}x`).ok, false);
  assert.equal(T.verifyLifecycleUnsubscribeToken(`${d}.`).ok, false);
  assert.equal(T.verifyLifecycleUnsubscribeToken('').ok, false);
  assert.equal(T.verifyLifecycleUnsubscribeToken('a.b.c').ok, false);
  assert.equal(T.verifyLifecycleUnsubscribeToken(CT.createClientActionToken({ uid: U1, inv: 'EST-1', typ: 'estimate' })).ok, false);
  assert.throws(() => T.createLifecycleUnsubscribeToken('not-a-uuid'));
});

test('unsubscribe token does not expire and is embedded in the email link', () => {
  const m = L.buildLifecycleEmail('day1_first_estimate', { userId: U1, appUrl: 'https://app.estimateace.com' });
  const url = new URL(m.unsubscribeUrl);
  assert.equal(T.verifyLifecycleUnsubscribeToken(url.searchParams.get('t')).userId, U1);
});

function fakeAdmin(row) {
  const state = { row: row ? { ...row } : null, updates: [] };
  const admin = {
    state,
    from() {
      const q = { _mode: 'select', _patch: null, _isNull: false };
      const api = {
        update(patch) { q._mode = 'update'; q._patch = patch; return api; },
        select() { return api; },
        eq() { return api; },
        is() { q._isNull = true; return api; },
        maybeSingle: async () => ({ data: state.row, error: null }),
        then(res) {
          if (q._mode === 'update') {
            if (state.row && !state.row.lifecycle_opted_out_at) {
              Object.assign(state.row, q._patch);
              state.updates.push(q._patch);
              return Promise.resolve({ data: [{ user_id: U1 }], error: null }).then(res);
            }
            return Promise.resolve({ data: [], error: null }).then(res);
          }
          return Promise.resolve({ data: state.row ? [state.row] : [], error: null }).then(res);
        },
      };
      return api;
    },
  };
  return admin;
}

test('opt-out is recorded once, then reported as already', async () => {
  const a = fakeAdmin({ user_id: U1, lifecycle_opted_out_at: null });
  assert.equal(await O.recordLifecycleOptOut(a, U1), 'recorded');
  assert.ok(a.state.row.lifecycle_opted_out_at);
  assert.equal(await O.recordLifecycleOptOut(a, U1), 'already');
  assert.equal(a.state.updates.length, 1);
  assert.deepEqual(Object.keys(a.state.updates[0]), ['lifecycle_opted_out_at'], 'touches nothing else');
  assert.equal(await O.recordLifecycleOptOut(fakeAdmin(null), U1), 'unavailable');
  assert.equal(await O.recordLifecycleOptOut(null, U1), 'unavailable');
});

// ---- wiring ---------------------------------------------------------------------
test('unsubscribe route: GET only confirms, POST records; invalid token is 400', async () => {
  const route = src('app/api/lifecycle/unsubscribe/route.ts');
  assert.match(route, /export async function GET/);
  assert.match(route, /export async function POST/);
  const getBody = route.slice(route.indexOf('export async function GET'), route.indexOf('export async function POST'));
  assert.doesNotMatch(getBody, /recordLifecycleOptOut/, 'GET must not opt out (mail scanners open links)');
  assert.match(route, /recordLifecycleOptOut\(getSupabaseAdmin\(\), verified\.userId\)/);
  assert.match(route, /status = 200|400/);
  const mod = await jiti.import(path.join(root, 'app/api/lifecycle/unsubscribe/route.ts'));
  const { NextRequest } = await jiti.import('next/server');
  const bad = await mod.GET(new NextRequest('https://app.estimateace.com/api/lifecycle/unsubscribe?t=junk'));
  assert.equal(bad.status, 400);
  const badPost = await mod.POST(new NextRequest('https://app.estimateace.com/api/lifecycle/unsubscribe?t=junk', { method: 'POST' }));
  assert.equal(badPost.status, 400);
  const ok = await mod.GET(new NextRequest(`https://app.estimateace.com/api/lifecycle/unsubscribe?t=${T.createLifecycleUnsubscribeToken(U1)}`));
  assert.equal(ok.status, 200);
  const html = await ok.text();
  assert.match(html, /Unsubscribe from EstimateAce tips\?/);
  assert.match(html, /<form method="post"/);
});

test('cron route: requires CRON_SECRET, and without a start date does nothing', async () => {
  const { handleLifecycleEmailsCron } = await jiti.import(path.join(root, 'lib/lifecycle-emails-cron.ts'));
  const { NextRequest } = await jiti.import('next/server');
  const req = (auth) =>
    new NextRequest('https://app.estimateace.com/api/cron/lifecycle-emails', { headers: auth ? { authorization: auth } : {} });
  delete process.env.CRON_SECRET;
  assert.equal((await handleLifecycleEmailsCron(req('Bearer x'))).status, 503);
  process.env.CRON_SECRET = 'cron-secret';
  assert.equal((await handleLifecycleEmailsCron(req())).status, 401);
  assert.equal((await handleLifecycleEmailsCron(req('Bearer wrong'))).status, 401);
  delete process.env.LIFECYCLE_EMAILS_START_AT;
  process.env.LIFECYCLE_EMAILS_MODE = 'send';
  const res = await handleLifecycleEmailsCron(req('Bearer cron-secret'));
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.startAtConfigured, false);
  assert.equal(json.sent, 0);
  assert.equal(json.planned, 0);
  delete process.env.LIFECYCLE_EMAILS_MODE;
});

test('vercel.json: exactly one lifecycle cron, once a day', () => {
  const cfg = JSON.parse(src('vercel.json'));
  const mine = cfg.crons.filter((c) => c.path === '/api/cron/lifecycle-emails');
  assert.equal(mine.length, 1);
  const parts = mine[0].schedule.split(' ');
  assert.equal(parts.length, 5);
  assert.match(parts[0], /^\d+$/);
  assert.match(parts[1], /^\d+$/);
  assert.deepEqual(parts.slice(2), ['*', '*', '*']);
});

test('documents/send stamps first_document_sent_at (best-effort, after a successful send)', () => {
  const route = src('app/api/documents/send/route.ts');
  assert.match(route, /claimSubscriptionMarker\(admin, ownerUserId, 'first_document_sent_at'\)/);
  assert.ok(route.indexOf("'first_document_sent_at'") > route.indexOf('if (!anyOk)'), 'only after the anyOk check');
  assert.match(src('lib/server-markers.ts'), /'first_document_sent_at'/);
});

test('deps + cron never delete, and the migration is additive only', () => {
  for (const f of ['lib/lifecycle-emails-deps.ts', 'lib/lifecycle-emails-cron.ts', 'lib/lifecycle-emails-runner.ts', 'lib/lifecycle-optout.ts']) {
    assert.doesNotMatch(src(f), /\.delete\(|\.remove\(|deleteUser/, f);
  }
  const sql = src('supabase/lifecycle-emails-2026-12.sql');
  assert.doesNotMatch(sql, /DROP\s+(TABLE|COLUMN)|DELETE\s+FROM|TRUNCATE/i);
  assert.match(sql, /PRIMARY KEY \(user_id, kind\)/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.lifecycle_email_candidates\(TIMESTAMPTZ, INTEGER\) TO service_role/);
});

test('send helper forwards List-Unsubscribe headers to Resend', () => {
  assert.match(src('lib/notifications.ts'), /payload\.headers = options\.headers/);
  assert.match(src('lib/lifecycle-emails-deps.ts'), /'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'/);
});
