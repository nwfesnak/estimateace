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
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      const candidates = [
        path.join(root, target + '.ts'),
        path.join(root, target + '.tsx'),
        path.join(root, target, 'index.ts'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
      }
    }
    return require(spec);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}


const R = loadTsModule('lib/client-morning-reminders.ts');
const cronRoute = fs.readFileSync(path.join(root, 'app/api/cron/client-appointment-reminders/route.ts'), 'utf8');
const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
const previewPage = fs.readFileSync(path.join(root, 'app/preview/client-reminder-timing/page.tsx'), 'utf8');
const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

const notified = (extra = {}) => ({
  at: '2026-12-01T18:00:00.000Z',
  kind: 'scheduled',
  status: 'notified',
  appointmentId: 'a1',
  emails: ['client@example.com'],
  phones: ['(704) 555-0100'],
  timeZone: 'America/New_York',
  ...extra,
});
// Mon Dec 14 2026, 2:00 PM EST
const APPT_AT = '2026-12-14T19:00:00.000Z';
const appt = { id: 'a1', estimateId: 'EST-1', jobName: 'Job', datetime: APPT_AT, notify: notified() };
const at = (iso) => new Date(iso);
const dueCount = (lead, nowIso, a = appt) => R.selectDueClientReminders([a], { clientReminderLead: lead }, at(nowIso)).length;

test('default lead is the morning-of 7 AM reminder; missing or invalid values fall back to it', () => {
  assert.equal(R.DEFAULT_CLIENT_REMINDER_LEAD, 'morning');
  for (const bad of [undefined, null, '', 'weekly', 5, {}, '3h']) assert.equal(R.resolveReminderLead(bad), 'morning');
  for (const ok of ['morning', '1h', '2h', '1d', '2d']) assert.equal(R.resolveReminderLead(ok), ok);
  // Same results as before the setting existed
  assert.equal(R.selectDueClientReminders([appt], {}, at('2026-12-14T12:05:00.000Z')).length, 1); // 7:05 AM EST
  assert.equal(R.selectDueClientReminders([appt], {}, at('2026-12-14T11:59:00.000Z')).length, 0);
  assert.equal(R.selectDueClientReminders([appt], { clientReminderLead: 'bogus' }, at('2026-12-14T12:05:00.000Z')).length, 1);
  assert.equal(R.selectDueClientReminders([appt], {}, at('2026-12-13T19:00:00.000Z')).length, 0); // day before: not in morning mode
});

test('lead times are 1h, 2h, 1d and 2d before the appointment', () => {
  assert.deepEqual(R.CLIENT_REMINDER_LEAD_MINUTES, { '1h': 60, '2h': 120, '1d': 1440, '2d': 2880 });
  assert.equal(R.CLIENT_REMINDER_LEAD_LABELS.morning.length > 0, true);
});

test('1 hour before: due on the run nearest 1:00 PM EST, not hours earlier', () => {
  assert.equal(dueCount('1h', '2026-12-14T18:00:00.000Z'), 1); // 1:00 PM EST exactly
  assert.equal(dueCount('1h', '2026-12-14T17:30:00.000Z'), 1); // 30 min early slack
  assert.equal(dueCount('1h', '2026-12-14T17:29:00.000Z'), 0);
  assert.equal(dueCount('1h', '2026-12-14T12:05:00.000Z'), 0); // the morning slot does not fire in 1h mode
  assert.equal(dueCount('1h', '2026-12-14T18:59:00.000Z'), 1); // missed-run grace, still before the appointment
});

test('2 hours before', () => {
  assert.equal(dueCount('2h', '2026-12-14T17:00:00.000Z'), 1);
  assert.equal(dueCount('2h', '2026-12-14T16:29:00.000Z'), 0);
  assert.equal(dueCount('2h', '2026-12-14T18:00:00.000Z'), 1); // 1 hour late grace edge
  assert.equal(dueCount('2h', '2026-12-14T18:01:00.000Z'), 0);
});

test('1 day and 2 days before', () => {
  assert.equal(dueCount('1d', '2026-12-13T19:00:00.000Z'), 1);
  assert.equal(dueCount('1d', '2026-12-13T07:00:00.000Z'), 0);
  assert.equal(dueCount('1d', '2026-12-14T12:05:00.000Z'), 0);
  assert.equal(dueCount('2d', '2026-12-12T19:00:00.000Z'), 1);
  assert.equal(dueCount('2d', '2026-12-12T07:00:00.000Z'), 0);
  assert.equal(dueCount('2d', '2026-12-13T19:00:00.000Z'), 0);
});

test('lead-time reminders do not depend on the local reminder hour or day, only on the clock', () => {
  const west = { ...appt, datetime: '2026-12-14T08:00:00.000Z', notify: notified({ timeZone: 'America/Los_Angeles' }) }; // midnight PST
  assert.equal(R.selectDueClientReminders([west], { clientReminderLead: '2h' }, at('2026-12-14T06:00:00.000Z')).length, 1);
});

test('never sends for an appointment that has started or passed, in any mode', () => {
  for (const lead of R.CLIENT_REMINDER_LEADS) {
    assert.equal(dueCount(lead, '2026-12-14T19:00:00.000Z'), 0, lead + ' at start time');
    assert.equal(dueCount(lead, '2026-12-14T19:30:00.000Z'), 0, lead + ' after start');
    assert.equal(dueCount(lead, '2026-12-15T12:05:00.000Z'), 0, lead + ' next day');
  }
  assert.equal(R.isLeadReminderDue(new Date(APPT_AT), at('2026-12-14T19:00:00.000Z'), '1h'), false);
  assert.equal(R.isLeadReminderDue(new Date('not a date'), at('2026-12-14T19:00:00.000Z'), '1h'), false);
});

test('changing the setting does not blast a reminder whose time already passed', () => {
  // Appointment is in 3 hours (11 AM EST now, appt 2 PM). Owner switches to "2 days before":
  // the 2-day moment is long gone, so nothing is sent. Same for "1 day before".
  assert.equal(dueCount('2d', '2026-12-14T16:00:00.000Z'), 0);
  assert.equal(dueCount('1d', '2026-12-14T16:00:00.000Z'), 0);
  // Appointment scheduled yesterday for today: the customer was just notified, no 2-day reminder.
  assert.equal(dueCount('2d', '2026-12-13T19:00:00.000Z'), 0);
});

test('skips schedule-only, no-recipient and mismatched notify in lead mode too', () => {
  const now = '2026-12-14T18:00:00.000Z';
  assert.equal(dueCount('1h', now, { ...appt, notify: notified({ status: 'scheduled_only' }) }), 0);
  assert.equal(dueCount('1h', now, { ...appt, notify: undefined }), 0);
  assert.equal(dueCount('1h', now, { ...appt, notify: notified({ appointmentId: 'other' }) }), 0);
  assert.equal(dueCount('1h', now, { ...appt, notify: notified({ emails: [], phones: [] }) }), 0);
  assert.equal(R.selectDueClientReminders([appt], { clientReminderLead: '1h', clientMorningReminderEnabled: false }, at(now)).length, 0);
});

test('claim key is per appointment time, so changing the lead never duplicates; rescheduling does not collide', () => {
  const k1 = R.clientReminderClaimKey('owner', appt);
  assert.equal(k1, R.clientReminderClaimKey('owner', { ...appt }));
  assert.notEqual(k1, R.clientReminderClaimKey('owner', { ...appt, datetime: '2026-12-14T20:00:00.000Z' }));
  assert.notEqual(k1, R.clientReminderClaimKey('owner2', appt));
  assert.ok(k1.length < 200);
  assert.ok(!k1.includes('2026-12-14')); // no day or lead in the key
  assert.equal(R.legacyClientReminderClaimKey('owner', 'a1', '2026-12-14'), 'appt-client-reminder:owner:a1:2026-12-14');
  assert.ok(R.CLIENT_REMINDER_CLAIM_SECONDS >= 3 * 24 * 60 * 60); // outlasts the longest lead (2 days)
});

test('simulated hourly runs: each lead sends exactly once and a mid-way setting change adds no second send', () => {
  const claimed = new Set();
  const sent = [];
  function runCron(nowIso, lead) {
    for (const d of R.selectDueClientReminders([appt], { clientReminderLead: lead }, at(nowIso))) {
      const key = R.clientReminderClaimKey('owner', d.appointment);
      if (claimed.has(key)) continue;
      claimed.add(key);
      if (d.lead === 'morning') {
        const legacy = R.legacyClientReminderClaimKey('owner', d.appointment.id, d.dateKey);
        if (claimed.has(legacy)) continue;
        claimed.add(legacy);
      }
      sent.push([nowIso, lead]);
    }
  }
  // Hourly runs from 2 days out to the appointment, lead = 1h the whole time
  const start = Date.parse('2026-12-12T00:00:00.000Z');
  for (let t = start; t < Date.parse(APPT_AT); t += 3600_000) runCron(new Date(t).toISOString(), '1h');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], '2026-12-14T18:00:00.000Z');
  // Owner now flips to every other setting: nothing more goes out for this appointment time
  for (const lead of R.CLIENT_REMINDER_LEADS) {
    for (let t = start; t < Date.parse(APPT_AT); t += 3600_000) runCron(new Date(t).toISOString(), lead);
  }
  assert.equal(sent.length, 1);
});

test('a reminder already sent by the old once-per-day claim blocks the morning run after deploy', () => {
  const legacy = R.legacyClientReminderClaimKey('owner', 'a1', '2026-12-14');
  const claimed = new Set([legacy]);
  const [d] = R.selectDueClientReminders([appt], {}, at('2026-12-14T13:00:00.000Z'));
  assert.equal(d.lead, 'morning');
  assert.equal(claimed.has(R.legacyClientReminderClaimKey('owner', d.appointment.id, d.dateKey)), true);
});

test('message wording follows the real day: today, tomorrow, or the date', () => {
  const base = { appointmentDateTime: APPT_AT, timeZone: 'America/New_York', companyName: 'Acme', jobName: 'Job' };
  const today = R.buildClientMorningReminderMessages({ ...base, now: at('2026-12-14T18:00:00.000Z') });
  assert.match(today.smsText, /is today at 2:00 PM/);
  assert.match(today.subject, /scheduled today at/);
  const tomorrow = R.buildClientMorningReminderMessages({ ...base, now: at('2026-12-13T19:00:00.000Z') });
  assert.match(tomorrow.smsText, /is tomorrow at 2:00 PM/);
  assert.match(tomorrow.emailHtml, /Your appointment is tomorrow at/);
  const later = R.buildClientMorningReminderMessages({ ...base, now: at('2026-12-12T19:00:00.000Z') });
  assert.match(later.smsText, /is on Mon, Dec 14 at 2:00 PM/);
  assert.match(later.smsText, /Reply STOP to opt out\.$/);
});

test('cron stays hourly, claims once per appointment time, and never reads the old per-day key in lead modes', () => {
  const cron = vercel.crons.find((c) => c.path === '/api/cron/client-appointment-reminders');
  assert.equal(cron.schedule, '0 * * * *');
  assert.match(cronRoute, /rateLimit\(clientReminderClaimKey\(ownerId, appt\), CLIENT_REMINDER_CLAIM_SECONDS, 1\)/);
  assert.match(cronRoute, /if \(due\.lead === 'morning'\)/);
  assert.match(cronRoute, /now,\n\s*\}\);/);
});

test('Profile wiring: stored on the settings profile, own component, default morning, no schema change', () => {
  assert.match(page, /clientReminderLead: 'morning' as ClientReminderLead/);
  assert.match(page, /clientReminderLead: resolveReminderLead\(full\.clientReminderLead\)/);
  assert.match(page, /<ClientReminderTimingSetting/);
  const comp = fs.readFileSync(path.join(root, 'components/ClientReminderTimingSetting.tsx'), 'utf8');
  assert.match(comp, /\(default\)/);
  assert.match(comp, /CLIENT_REMINDER_LEADS\.map/);
  assert.equal(fs.existsSync(path.join(root, 'supabase/client-reminder-timing.sql')), false);
});

test('preview route is mock-only and 404s in production', () => {
  assert.match(previewPage, /process\.env\.VERCEL_ENV === 'production'\) notFound\(\)/);
});
