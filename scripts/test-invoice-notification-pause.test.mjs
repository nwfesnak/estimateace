// Per-invoice pause of automatic client reminders + "Last notification" (time + channel).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, mocks = {}, cache = new Map()) {
  const full = path.join(root, relPath);
  if (cache.has(full)) return cache.get(full).exports;
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React },
  }).outputText;
  const mod = { exports: {} };
  cache.set(full, mod);
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/') || spec.startsWith('.')) {
      const target = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(full), spec);
      for (const c of [target + '.ts', target + '.tsx', path.join(target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks, cache);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const OWNER = '4bcf4c61-0000-4000-8000-000000000001';
const OTHER = '99999999-0000-4000-8000-000000000002';
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

/** Minimal in-memory supabase: select/eq/is/limit/maybeSingle, update, insert. */
function fakeAdmin(state) {
  return {
    from(table) {
      const filters = [];
      let patch = null;
      let insertRow = null;
      const match = (r) => filters.every(([c, v, op]) => (op === 'is' ? r[c] == null : String(r[c]) === String(v)));
      const q = {
        select: () => q,
        eq: (c, v) => (filters.push([c, v]), q),
        is: (c, v) => (filters.push([c, v, 'is']), q),
        limit: () => q,
        update: (p) => ((patch = p), q),
        insert: (r) => ((insertRow = r), q),
        maybeSingle: async () => {
          const hit = (state[table] || []).find(match);
          return { data: hit ? structuredClone(hit) : null, error: null };
        },
        then(resolve) {
          const rows = (state[table] ||= []);
          if (insertRow) {
            if (rows.some((r) => r.id === insertRow.id)) return resolve({ data: null, error: { code: '23505', message: 'dup' } });
            rows.push(structuredClone(insertRow));
            return resolve({ data: null, error: null });
          }
          if (patch) {
            const hits = rows.filter(match);
            for (const r of hits) Object.assign(r, structuredClone(patch));
            state.updates.push({ table, patch: structuredClone(patch) });
            return resolve({ data: hits.map((r) => ({ id: r.id })), error: null });
          }
          return resolve({ data: rows.filter(match).map((r) => structuredClone(r)), error: null });
        },
      };
      return q;
    },
  };
}

function invoice(id, extra = {}) {
  return {
    id,
    user_id: OWNER,
    invoiceNumber: id,
    documentType: 'invoice',
    jobName: 'Job ' + id,
    emails: ['client@example.com'],
    phones: ['7045550100'],
    items: [{ qty: 1, price: 500, total: 500, description: 'work' }],
    paymentStatus: 'pending',
    amountPaid: 0,
    profile: { company: 'Demo Co', _invoiceSentAt: daysAgo(5) },
    updated_at: daysAgo(1),
    ...extra,
  };
}

function settings(state = {}) {
  return {
    id: `SETTINGS-${OWNER}`,
    user_id: OWNER,
    documentType: 'settings',
    profile: { company: 'Demo Co', invoiceReminderDays: 2, invoiceNotificationState: state },
    updated_at: daysAgo(2),
  };
}

function cronSetup({ rows }) {
  const state = { estimates: rows, updates: [], emails: [], sms: [] };
  const admin = fakeAdmin(state);
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/notifications': {
      sendEmailNotification: async (to) => (state.emails.push(to), { ok: true }),
      sendSmsNotification: async (to) => (state.sms.push(to), { ok: true }),
    },
    '@/lib/client-action-token': { createClientActionToken: () => 'tok' },
    '@/lib/stripe-server': { getAppUrl: () => 'https://app.example' },
  };
  const route = loadTsModule('app/api/cron/invoice-reminders/route.ts', mocks);
  return { state, route };
}

const cronReq = () => ({ headers: { get: () => null }, url: 'https://app.example/api/cron/invoice-reminders' });

test('cron skips a paused invoice and still reminds an active one', async () => {
  const { state, route } = cronSetup({
    rows: [
      settings({ 'INV-PAUSED': { paused: true, pausedAt: daysAgo(1) } }),
      invoice('INV-PAUSED'),
      invoice('INV-ACTIVE'),
    ],
  });
  const res = await route.GET(cronReq());
  const body = res.data ?? (await res.json());
  assert.equal(body.paused, 1);
  assert.equal(body.sent, 1);
  assert.deepEqual(state.emails, ['client@example.com']);
  const pausedRow = state.estimates.find((r) => r.id === 'INV-PAUSED');
  assert.equal(pausedRow.profile._invoiceLastReminderAt, undefined, 'paused invoice not stamped');
  const activeRow = state.estimates.find((r) => r.id === 'INV-ACTIVE');
  assert.ok(activeRow.profile._invoiceLastReminderAt, 'active invoice reminded');
});

test('cron records the reminder in the SETTINGS log with both channels, keeping the pause map', async () => {
  const { state, route } = cronSetup({
    rows: [settings({ 'INV-PAUSED': { paused: true } }), invoice('INV-ACTIVE')],
  });
  await route.GET(cronReq());
  const s = state.estimates.find((r) => r.id === `SETTINGS-${OWNER}`);
  const log = s.profile.invoiceNotificationState;
  assert.equal(log['INV-PAUSED'].paused, true, 'other invoice pause kept');
  assert.deepEqual(log['INV-ACTIVE'].lastChannels, ['email', 'sms']);
  assert.equal(log['INV-ACTIVE'].lastKind, 'reminder');
  assert.ok(Date.parse(log['INV-ACTIVE'].lastAt) > 0);
});

test('resumed invoice (paused:false) is reminded again', async () => {
  const { state, route } = cronSetup({
    rows: [settings({ 'INV-A': { paused: false, resumedAt: daysAgo(0) } }), invoice('INV-A')],
  });
  const res = await route.GET(cronReq());
  const body = res.data ?? (await res.json());
  assert.equal(body.paused, 0);
  assert.equal(body.sent, 1);
  assert.equal(state.emails.length, 1);
});

test('pause / resume / sent helpers keep other settings keys and latest time wins', () => {
  const S = loadTsModule('lib/invoice-notification-state.ts');
  const base = { company: 'Demo Co', invoiceReminderDays: 4 };
  const paused = S.withInvoiceNotificationsPaused(base, 'INV-1', true, '2026-12-08T10:00:00.000Z');
  assert.equal(paused.company, 'Demo Co');
  assert.equal(paused.invoiceReminderDays, 4);
  assert.equal(S.isInvoiceNotificationsPaused(S.readInvoiceNotificationState(paused), 'INV-1'), true);
  const resumed = S.withInvoiceNotificationsPaused(paused, 'INV-1', false, '2026-12-08T11:00:00.000Z');
  assert.equal(S.isInvoiceNotificationsPaused(S.readInvoiceNotificationState(resumed), 'INV-1'), false);
  assert.equal(base.invoiceNotificationState, undefined, 'input not mutated');

  let logged = S.withInvoiceNotificationSent(paused, 'INV-1', {
    at: '2026-12-08T12:00:00.000Z',
    channels: ['sms'],
    kind: 'manual',
  });
  logged = S.withInvoiceNotificationSent(logged, 'INV-1', {
    at: '2026-12-07T12:00:00.000Z',
    channels: ['email'],
    kind: 'reminder',
  });
  const e = S.readInvoiceNotificationState(logged)['INV-1'];
  assert.equal(e.lastAt, '2026-12-08T12:00:00.000Z', 'older event does not replace newer');
  assert.deepEqual(e.lastChannels, ['sms']);
  assert.equal(e.paused, true, 'logging a send does not change pause');
});

test('last notification: older _invoiceSentAt / _invoiceLastReminderAt show; none -> None sent yet', () => {
  const S = loadTsModule('lib/invoice-notification-state.ts');
  const none = S.deriveLastInvoiceNotification({ id: 'INV-X', profile: {} }, undefined);
  assert.equal(none, null);
  assert.equal(S.formatLastInvoiceNotification(none), 'Last notification: None sent yet');

  const legacy = S.deriveLastInvoiceNotification(
    { profile: { _invoiceSentAt: '2026-12-01T15:00:00.000Z', _invoiceLastReminderAt: '2026-12-03T15:00:00.000Z' } },
    undefined
  );
  assert.equal(legacy.at, '2026-12-03T15:00:00.000Z');
  assert.deepEqual(legacy.channels, [], 'legacy marks carry no channel');
  const legacyText = S.formatLastInvoiceNotification(legacy, { timeZone: 'America/New_York' });
  assert.match(legacyText, /^Last notification: Dec 3, 2026, 10:00 AM$/);

  const logged = S.deriveLastInvoiceNotification(
    { profile: { _invoiceSentAt: '2026-12-01T15:00:00.000Z' } },
    { lastAt: '2026-12-05T20:30:00.000Z', lastChannels: ['email', 'sms'], lastKind: 'reminder' }
  );
  assert.equal(
    S.formatLastInvoiceNotification(logged, { timeZone: 'America/New_York' }),
    'Last notification: Dec 5, 2026, 3:30 PM · Email + SMS'
  );
  // Local time: same instant in Pacific shows the Pacific clock.
  assert.match(S.formatLastInvoiceNotification(logged, { timeZone: 'America/Los_Angeles' }), /12:30 PM/);
});

test('manual Send is logged server-side and is not blocked by pause (source check)', () => {
  const send = fs.readFileSync(path.join(root, 'app/api/documents/send/route.ts'), 'utf8');
  assert.match(send, /withInvoiceNotificationSent\(p, invoiceNumber/);
  assert.doesNotMatch(send, /isInvoiceNotificationsPaused/, 'manual send never checks pause');
  const cron = fs.readFileSync(path.join(root, 'app/api/cron/invoice-reminders/route.ts'), 'utf8');
  assert.match(cron, /isInvoiceNotificationsPaused/);
});

test('API: crew need the Invoices tab, same as saving an invoice (source check)', () => {
  const api = fs.readFileSync(path.join(root, 'app/api/invoices/notifications/route.ts'), 'utf8');
  assert.match(api, /crewCanWriteDocumentRow\(ws\.tabAccess, \{ documentType: 'invoice' \}/);
  assert.match(api, /crewCanWriteDocumentRow\(ctx\.tabAccess, row/);
  assert.match(api, /\.eq\('user_id', ctx\.ownerUserId\)/, 'invoice must belong to the workspace');
});
