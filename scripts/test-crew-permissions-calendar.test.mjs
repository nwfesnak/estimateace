import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, mocks = {}) {
  const full = path.join(root, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      for (const c of [path.join(root, target + '.ts'), path.join(root, target + '.tsx'), path.join(root, target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', transpiled)(localRequire, mod, mod.exports);
  return mod.exports;
}

const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// ---------------------------------------------------------------------------
// In-memory Supabase: "admin" sees everything; a user client only sees its own rows (RLS).
// ---------------------------------------------------------------------------
class Query {
  constructor(tables, table, scope) {
    Object.assign(this, { tables, table, scope, filters: [], op: 'select', patch: null });
  }
  select() { return this; }
  eq(c, v) { this.filters.push([c, v]); return this; }
  update(p) { this.op = 'update'; this.patch = p; return this; }
  upsert(row) { this.op = 'upsert'; this.patch = row; return this; }
  delete() { this.op = 'delete'; return this; }
  order() { return this; }
  limit() { return this; }
  rows() {
    return this.tables[this.table].filter(
      (r) =>
        this.filters.every(([c, v]) => r[c] === v) &&
        (this.scope === null || this.table !== 'estimates' || r.user_id === this.scope)
    );
  }
  async run() {
    if (this.op === 'select') return { data: this.rows(), error: null };
    if (this.op === 'update') {
      for (const r of this.rows()) Object.assign(r, this.patch);
      return { data: null, error: this.failWrites ? { message: 'boom' } : null };
    }
    if (this.op === 'delete') {
      if (this.failWrites) return { data: null, error: { message: 'boom' } };
      const gone = new Set(this.rows());
      this.tables[this.table] = this.tables[this.table].filter((r) => !gone.has(r));
      return { data: null, error: null };
    }
    const row = this.patch;
    if (this.scope !== null && row.user_id !== this.scope) {
      return { data: null, error: { message: 'new row violates row-level security policy' } };
    }
    const i = this.tables[this.table].findIndex((r) => r.id === row.id);
    if (i >= 0) this.tables[this.table][i] = { ...row };
    else this.tables[this.table].push({ ...row });
    return { data: null, error: null };
  }
  async maybeSingle() { const { data } = await this.run(); return { data: data[0] || null, error: null }; }
  then(res, rej) { return this.run().then(res, rej); }
}
function makeClient(tables, scope, opts = {}) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: scope } }, error: null }) },
    from(table) {
      const q = new Query(tables, table, scope);
      q.failWrites = !!opts.failWrites;
      return q;
    },
  };
}
const nextServer = {
  NextResponse: { json: (body, init) => ({ status: init?.status || 200, body }) },
};
function req(userId, body, method = 'POST') {
  return {
    method,
    url: 'https://app.test/api/x',
    headers: { get: (k) => (k.toLowerCase() === 'authorization' ? `Bearer ${userId}` : null) },
    json: async () => body ?? {},
  };
}

const OWNER = 'owner-1';
const CREW_FULL = 'crew-full';
const CREW_LIMITED = 'crew-limited';
const CREW_NO_CAL = 'crew-nocal';
const CREW_INACTIVE = 'crew-inactive';
const ALL_TABS = { dashboard: true, estimates: true, invoices: true, newEstimate: true, reports: true, calendar: true, recurring: true, receptionist: true };

function seed({ ownerSettings = true } = {}) {
  const crew = (id, role, extra = {}) => ({
    owner_user_id: OWNER, crew_user_id: id, role, can_see_pricing: false,
    can_see_estimates_and_financials: false, tab_access: ALL_TABS, seat_status: 'active', ...extra,
  });
  return {
    crew_members: [
      crew(CREW_FULL, 'full'),
      crew(CREW_LIMITED, 'limited'),
      crew(CREW_NO_CAL, 'limited', { tab_access: { ...ALL_TABS, calendar: false } }),
      crew(CREW_INACTIVE, 'full', { seat_status: 'pending' }),
    ],
    estimates: ownerSettings
      ? [{
          id: `SETTINGS-${OWNER}`, user_id: OWNER, jobName: '__settings__', documentType: 'settings',
          profile: { company: 'Acme Roofing', paymentSettings: { venmo: true }, chargeCCFee: true, _appointments: [] },
        }]
      : [],
  };
}

function loadSyncRoute(tables) {
  const admin = makeClient(tables, null);
  const mocks = {
    'next/server': nextServer,
    '@supabase/supabase-js': { createClient: (_u, _k, o) => makeClient(tables, String(o.global.headers.Authorization).replace('Bearer ', '')) },
    '@/lib/supabase/auth-user': { TWO_STEP_REQUIRED: 'two-step', twoStepPending: () => false },
    '@/lib/billing-access': { enforceAppAccess: async () => null },
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  return loadTsModule('app/api/appointments/sync/route.ts', mocks);
}

const appt = (id, extra = {}) => ({
  id, estimateId: 'EST-1', jobName: 'Smith deck', invoiceNumber: 'EST-1', datetime: '2026-12-20T15:00:00.000Z', ...extra,
});
const ownerCal = (t) => t.estimates.find((r) => r.id === `SETTINGS-${OWNER}`).profile;

// ---------------------------------------------------------------------------
// 1. Calendar: crew appointments belong to the owner's calendar
// ---------------------------------------------------------------------------
test('crew appointment is saved on the OWNER calendar, not on a settings row of the crew login', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  const res = await route.POST(req(CREW_LIMITED, { appointments: [appt('100')], profile: { company: 'CREW SNAPSHOT', paymentSettings: {} } }));
  assert.equal(res.status, 200);
  assert.deepEqual(ownerCal(t)._appointments.map((a) => a.id), ['100']);
  assert.equal(t.estimates.some((r) => r.id === `SETTINGS-${CREW_LIMITED}`), false, 'no settings row for the crew login');
  assert.equal(t.estimates.some((r) => r.user_id === CREW_LIMITED), false);
  // A crew login never overwrites company settings with its (redacted) profile snapshot.
  assert.equal(ownerCal(t).company, 'Acme Roofing');
  assert.deepEqual(ownerCal(t).paymentSettings, { venmo: true });
  assert.equal(ownerCal(t).chargeCCFee, true);
});

test('owner and crew both read the same calendar', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  await route.POST(req(CREW_FULL, { appointments: [appt('200')] }));
  await route.POST(req(OWNER, { appointments: [appt('201')], profile: { company: 'Acme Roofing' } }));
  for (const who of [OWNER, CREW_FULL, CREW_LIMITED]) {
    const res = await route.GET(req(who, null, 'GET'));
    assert.equal(res.status, 200, who);
    assert.deepEqual(res.body.appointments.map((a) => a.id).sort(), ['200', '201'], who);
  }
});

test('a save merges: a stale device cannot wipe an appointment another login added', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  await route.POST(req(CREW_LIMITED, { appointments: [appt('300')] }));
  const res = await route.POST(req(OWNER, { appointments: [appt('301')], profile: {} }));
  assert.deepEqual(res.body.appointments.map((a) => a.id).sort(), ['300', '301']);
  assert.deepEqual(ownerCal(t)._appointments.map((a) => a.id).sort(), ['300', '301']);
});

test('owner keeps payment settings and card-fee switch when syncing the calendar', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  await route.POST(req(OWNER, { appointments: [appt('1')], profile: { company: 'Acme Roofing', paymentSettings: { venmo: false }, chargeCCFee: false } }));
  assert.deepEqual(ownerCal(t).paymentSettings, { venmo: true });
  assert.equal(ownerCal(t).chargeCCFee, true);
});

test('deleting removes the appointment and a stale device cannot bring it back', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  await route.POST(req(CREW_FULL, { appointments: [appt('400'), appt('401')] }));
  const del = await route.POST(req(OWNER, { appointments: [appt('401')], removedIds: ['400'], profile: {} }));
  assert.equal(del.status, 200);
  assert.deepEqual(ownerCal(t)._appointments.map((a) => a.id), ['401']);
  const stale = await route.POST(req(CREW_FULL, { appointments: [appt('400'), appt('401')] }));
  assert.deepEqual(stale.body.appointments.map((a) => a.id), ['401']);
  const get = await route.GET(req(CREW_FULL, null, 'GET'));
  assert.deepEqual(get.body.removedIds, ['400']);
});

test('Limited crew cannot delete appointments; Full crew can', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  await route.POST(req(CREW_LIMITED, { appointments: [appt('500')] }));
  const denied = await route.POST(req(CREW_LIMITED, { appointments: [], removedIds: ['500'] }));
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'crew_limited_role');
  assert.deepEqual(ownerCal(t)._appointments.map((a) => a.id), ['500']);
  const ok = await route.POST(req(CREW_FULL, { appointments: [], removedIds: ['500'] }));
  assert.equal(ok.status, 200);
  assert.deepEqual(ownerCal(t)._appointments, []);
});

test('crew without the Calendar tab, or with an inactive seat, cannot read or write the calendar', async () => {
  const t = seed();
  const route = loadSyncRoute(t);
  for (const who of [CREW_NO_CAL, CREW_INACTIVE]) {
    assert.equal((await route.POST(req(who, { appointments: [appt('600')] }))).status, 403, who);
    assert.equal((await route.GET(req(who, null, 'GET'))).status, 403, who);
  }
  assert.deepEqual(ownerCal(t)._appointments, []);
});

test('crew cannot create the owner settings row when the owner has none yet', async () => {
  const t = seed({ ownerSettings: false });
  const route = loadSyncRoute(t);
  const res = await route.POST(req(CREW_FULL, { appointments: [appt('700')] }));
  assert.equal(res.status, 409);
  assert.equal(t.estimates.length, 0);
});

// ---------------------------------------------------------------------------
// 1b. Pure merge rules
// ---------------------------------------------------------------------------
test('mergeAppointmentLists / mergeServerAppointmentsIntoLocal', () => {
  const S = loadTsModule('lib/appointment-sync.ts');
  const m = S.mergeAppointmentLists({ stored: [appt('a'), appt('b')], incoming: [appt('b', { jobName: 'new' }), appt('c'), { nope: 1 }, appt('c')], removedIds: ['a'], previouslyRemoved: ['z'] });
  assert.deepEqual(m.appointments.map((x) => x.id), ['b', 'c']);
  assert.equal(m.appointments[0].jobName, 'new');
  assert.deepEqual(m.removedIds, ['z', 'a']);
  assert.equal(S.mergeAppointmentLists({ stored: 'x', incoming: null }).appointments.length, 0);
  const many = Array.from({ length: 300 }, (_, i) => String(i));
  assert.equal(S.mergeAppointmentLists({ stored: [], incoming: [], removedIds: many }).removedIds.length, S.MAX_REMOVED_APPOINTMENT_IDS);
  const local = [{ id: '1', notify: { status: 'sent' } }, { id: '2' }, { id: '3' }];
  const server = [{ id: '1' }, { id: '4' }];
  const out = S.mergeServerAppointmentsIntoLocal(local, server, ['3']);
  assert.deepEqual(out.map((x) => x.id), ['1', '2', '4']);
  assert.deepEqual(out[0].notify, { status: 'sent' }, 'local notify kept when the server copy has none');
});

test('reminder send route reads and writes the owner settings row for crew', () => {
  const src = read('app/api/appointment-reminders/send/route.ts');
  assert.doesNotMatch(src, /settingsDocId\(user\.id\)/);
  assert.match(src, /settingsDocId\(ownerId\)/);
  assert.match(src, /user_id: ownerId/);
  const page = read('app/page.tsx');
  assert.match(page, /!supabase \|\| currentCrew\) return;\s*\n\s*\n?\s*const checkMorningReminder/);
});

// ---------------------------------------------------------------------------
// 2. Full / Limited access is enforced on the server
// ---------------------------------------------------------------------------
function loadWorkspace(tables) {
  const admin = makeClient(tables, null);
  return {
    W: loadTsModule('lib/workspace.ts', { 'next/server': nextServer, '@/lib/supabase/admin': { getSupabaseAdmin: () => admin } }),
    admin,
  };
}

test('requireWorkspaceOwner({ requireFullRole }) lets owners and Full crew through and refuses Limited crew', async () => {
  const t = seed();
  t.crew_members.find((c) => c.crew_user_id === CREW_LIMITED).can_see_pricing = true;
  t.crew_members.find((c) => c.crew_user_id === CREW_LIMITED).can_see_estimates_and_financials = true;
  t.crew_members.find((c) => c.crew_user_id === CREW_FULL).can_see_pricing = true;
  t.crew_members.find((c) => c.crew_user_id === CREW_FULL).can_see_estimates_and_financials = true;
  const { W, admin } = loadWorkspace(t);
  const opts = { requireFinancials: true, requireFullRole: true };
  const owner = await W.requireWorkspaceOwner(OWNER, admin, opts);
  assert.equal(owner.denied, undefined);
  assert.equal(owner.isFullRole, true);
  const full = await W.requireWorkspaceOwner(CREW_FULL, admin, opts);
  assert.equal(full.denied, undefined);
  assert.equal(full.ownerUserId, OWNER);
  assert.equal(full.isFullRole, true);
  // Limited crew with BOTH visibility boxes ticked is still refused: the role is what limits them.
  const limited = await W.requireWorkspaceOwner(CREW_LIMITED, admin, opts);
  assert.equal(limited.denied.status, 403);
  assert.equal(limited.denied.body.code, 'crew_limited_role');
  // Without the option, Limited crew keep working as before (view / edit / schedule).
  const plain = await W.requireWorkspaceOwner(CREW_LIMITED, admin, { requireTab: 'calendar' });
  assert.equal(plain.denied, undefined);
  assert.equal(plain.isFullRole, false);
});

test('customer-facing routes require the Full role', () => {
  for (const f of [
    'app/api/documents/send/route.ts',
    'app/api/recurring/send/route.ts',
    'app/api/recurring/checkout/route.ts',
    'app/api/payments/job-checkout/route.ts',
  ]) {
    assert.match(read(f), /requireFinancials: true, requireFullRole: true/, f);
  }
  // Appointment texts/emails to the customer: Full only; scheduling and previews stay open to Limited.
  const notify = read('app/api/appointment-notify/route.ts');
  assert.match(notify, /\(sendEmail \|\| sendSms\) && !preview && !ws\.isFullRole\) return crewLimitedDeniedResponse\(\)/);
  // Recurring plans: Limited can add / edit / pause but not cancel or delete.
  const plans = read('app/api/recurring/plans/route.ts');
  assert.match(plans, /\(action === 'cancel' \|\| action === 'delete'\) && !ws\.isFullRole/);
});

test('documents stay owner-only to delete for every crew login', () => {
  const proxy = read('app/api/crew/data/[table]/route.ts');
  assert.match(proxy, /export async function DELETE\(\) \{\s*return deny\(403, 'Only the account owner can delete documents\.'\)/);
  const page = read('app/page.tsx');
  assert.match(page, /if \(currentCrew\) \{\s*showMessage\('Only the account owner can delete documents\.'\)/);
});

test('UI: Limited crew get no appointment Delete button or notify button, and the banner says what Limited means', () => {
  const page = read('app/page.tsx');
  assert.match(page, /const crewLimited = !!currentCrew && currentCrew\.role !== 'full'/);
  assert.match(page, /\{!crewLimited && \(\s*<Button[^>]*\n[^]*?title="Delete appointment"/);
  assert.match(page, /crewLimited \|\|\s*schedulingAppointment/);
  assert.match(page, /Limited access: can’t message customers or delete/);
  assert.match(page, /if \(crewLimited\) \{\s*showMessage\('Limited crew cannot delete appointments/);
});

test('UI: the Full/Limited switch reads left-to-right Limited, toggle, Full (knob right = Full)', () => {
  const page = read('app/page.tsx');
  const a = page.indexOf(">Limited</span>");
  const b = page.indexOf('crew-role-toggle-');
  const c = page.indexOf(">Full</span>", b);
  assert.ok(a > 0 && b > a && c > b, 'Limited, toggle, Full in that order');
  assert.match(page, /crew-role-help-/);
});

// ---------------------------------------------------------------------------
// 3. Default tab access stays "all 8 allowed" (flagged in the PR, not changed)
// ---------------------------------------------------------------------------
test('new crew still start with all 8 tabs allowed (unchanged default)', () => {
  const T = loadTsModule('lib/crew-tab-access.ts');
  assert.equal(T.CREW_TAB_KEYS.length, 8);
  assert.ok(T.CREW_TAB_KEYS.every((k) => T.DEFAULT_CREW_TAB_ACCESS[k] === true));
  assert.ok(T.CREW_TAB_KEYS.every((k) => T.normalizeCrewTabAccess(null)[k] === true));
});

// ---------------------------------------------------------------------------
// 4. Removing crew waits for the server
// ---------------------------------------------------------------------------
test('UI: Delete waits for the server, keeps the row and shows the error when it fails', () => {
  const page = read('app/page.tsx');
  const start = page.indexOf('data-testid={`crew-delete-${crew.email}`}');
  assert.ok(start > 0);
  const block = page.slice(start, start + 2200);
  const awaitAt = block.indexOf('await removeCrewMember(');
  const failAt = block.indexOf('if (!result.ok)');
  const dropAt = block.indexOf('teammates: (prev.teammates');
  const removedMsg = block.indexOf("showMessage('Crew member removed')");
  assert.ok(awaitAt > 0 && failAt > awaitAt && dropAt > failAt && removedMsg > dropAt, 'row is dropped only after an ok answer');
  assert.match(block.slice(failAt, dropAt), /showMessage\(.*result\.error.*\);\s*return;/s);
  assert.match(block, /disabled=\{crewRemoveBusy === crew\.email\}/);
  const fn = page.slice(page.indexOf('const removeCrewMember = async'), page.indexOf('const deleteOwnAccount'));
  assert.match(fn, /res\.ok \|\| res\.status === 404/);
  assert.match(fn, /Network error\. This crew member was not removed/);
  assert.doesNotMatch(fn, /still remove from local list/);
});

test('POST /api/crew/remove only answers ok once the crew row is really gone', async () => {
  const t = { ...seed(), };
  t.crew_members.forEach((c, i) => { c.id = 'm' + i; c.email = c.crew_user_id + '@x.test'; });
  t.crew_members.forEach((c) => { c.stripe_subscription_id = null; });
  t.crew_seat_subscriptions = [];
  const admin = {
    ...makeClient(t, null),
    auth: { admin: { getUserById: async () => ({ data: { user: null } }), deleteUser: async () => ({}) } },
  };
  const mocksFor = (failDelete) => ({
    'next/server': nextServer,
    '@/lib/supabase/auth-user': { getUserFromRequest: async () => ({ user: { id: OWNER }, error: null }) },
    '@/lib/supabase/admin': {
      getSupabaseAdmin: () => ({
        auth: admin.auth,
        from(table) {
          const q = new Query(t, table, null);
          q.failWrites = failDelete && table === 'crew_members';
          return q;
        },
      }),
    },
    '@/lib/stripe-server': { getStripe: () => null },
    '@/lib/crew-billing': { cancelCrewSeatNow: async () => {} },
  });
  const failing = loadTsModule('app/api/crew/remove/route.ts', mocksFor(true));
  const bad = await failing.POST(req(OWNER, { email: 'crew-full@x.test' }));
  assert.equal(bad.status, 500);
  assert.match(bad.body.error, /Could not remove this crew member/);
  assert.equal(t.crew_members.some((c) => c.crew_user_id === CREW_FULL), true, 'row still there');
  const working = loadTsModule('app/api/crew/remove/route.ts', mocksFor(false));
  const good = await working.POST(req(OWNER, { email: 'crew-full@x.test' }));
  assert.equal(good.status, 200);
  assert.equal(t.crew_members.some((c) => c.crew_user_id === CREW_FULL), false);
  const missing = await working.POST(req(OWNER, { email: 'nobody@x.test' }));
  assert.equal(missing.status, 404);
});
