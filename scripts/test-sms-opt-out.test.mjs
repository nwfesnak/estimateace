// Run: npm run test:sms-opt-out — Twilio 21610 -> sms_opt_ins, and skipping opted-out numbers.
// Twilio and Supabase are mocked; nothing is sent and no database is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, mocks = {}) {
  const src = fs.readFileSync(path.join(root, relPath), 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      for (const c of [path.join(root, target + '.ts'), path.join(root, target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', transpiled)(localRequire, mod, mod.exports);
  return mod.exports;
}

function e164(p) {
  const d = String(p).replace(/\D/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return null;
}

/** In-memory stand-in for the sms_opt_ins table, shaped like the supabase-js calls the store makes. */
function fakeAdmin(rows) {
  return {
    from(table) {
      assert.equal(table, 'sms_opt_ins');
      return {
        upsert: async (row) => {
          rows.set(row.phone, { ...(rows.get(row.phone) || {}), ...row });
          return { error: null };
        },
        select: () => ({
          eq: (_col, phone) => ({ maybeSingle: async () => ({ data: rows.get(phone) || null }) }),
        }),
      };
    },
  };
}

const PHONE = '+15551230001';

function setup({ rows = new Map(), twilio = [] } = {}) {
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => fakeAdmin(rows) },
    '@/lib/notifications': { formatPhoneE164: e164 },
    '@/lib/rate-limit': {
      isUsPhoneE164: (p) => /^\+1\d{10}$/.test(p),
      rateLimit: async () => ({ allowed: true }),
      SEND_LIMITS: { smsGlobalPerDay: () => 1000 },
    },
  };
  const optOut = loadTsModule('lib/sms-opt-out.ts', mocks);
  const notifications = loadTsModule('lib/notifications.ts', mocks);
  const fetchCalls = [];
  global.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), method: init?.method || 'GET', body: init?.body });
    const next = twilio.shift() || { status: 201, json: { sid: 'SM1', status: 'queued' } };
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => JSON.stringify(next.json),
      json: async () => next.json,
    };
  };
  return { rows, optOut, notifications, fetchCalls };
}

process.env.TWILIO_ACCOUNT_SID = 'ACtest';
process.env.TWILIO_AUTH_TOKEN = 'tok';
process.env.TWILIO_PHONE_NUMBER = '+15550000000';
delete process.env.TWILIO_MESSAGING_SERVICE_SID;

const unsubscribed = {
  status: 400,
  json: { code: 21610, message: 'Attempt to send to unsubscribed recipient', status: 400 },
};

test('isTwilioUnsubscribedCode accepts 21610 as number or string only', () => {
  const { optOut } = setup();
  assert.equal(optOut.isTwilioUnsubscribedCode(21610), true);
  assert.equal(optOut.isTwilioUnsubscribedCode('21610'), true);
  for (const c of [21211, 30034, 30007, 21608, 0, '', null, undefined, 'abc']) {
    assert.equal(optOut.isTwilioUnsubscribedCode(c), false, String(c));
  }
});

test('recordTwilioSendFailure marks the number opted out on 21610', async () => {
  const { optOut, rows } = setup();
  assert.equal(await optOut.recordTwilioSendFailure(PHONE, 21610, 'test'), true);
  const row = rows.get(PHONE);
  assert.equal(row.opted_in, false);
  assert.equal(row.method, 'twilio_21610');
  assert.ok(row.opted_out_at, 'opted_out_at is set');
  assert.equal(await optOut.isSmsNumberOptedOut(PHONE), true);
});

test('recordTwilioSendFailure leaves the number alone on other errors', async () => {
  const { optOut, rows } = setup();
  for (const code of [21211, 21608, 30003, 30007, 30034, undefined, null]) {
    assert.equal(await optOut.recordTwilioSendFailure(PHONE, code), false);
  }
  assert.equal(rows.size, 0);
  assert.equal(await optOut.isSmsNumberOptedOut(PHONE), false);
});

test('isSmsNumberOptedOut: STOP blocks; no row, pending START and opted-in do not', async () => {
  const rows = new Map([
    ['+15551230002', { opted_in: false, method: 'sms_keyword_stop' }],
    ['+15551230003', { opted_in: false, method: 'sms_keyword_pending', opted_out_at: '2026-01-01' }],
    ['+15551230004', { opted_in: true, method: 'sms_keyword_yes' }],
  ]);
  const { optOut } = setup({ rows });
  assert.equal(await optOut.isSmsNumberOptedOut('+15551230002'), true);
  assert.equal(await optOut.isSmsNumberOptedOut('+15551230003'), false);
  assert.equal(await optOut.isSmsNumberOptedOut('+15551230004'), false);
  assert.equal(await optOut.isSmsNumberOptedOut('+15551230009'), false);
});

test('sendSmsNotification skips an opted-out number without calling Twilio', async () => {
  const rows = new Map([[PHONE, { opted_in: false, method: 'sms_keyword_stop' }]]);
  const { notifications, fetchCalls } = setup({ rows });
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(r.ok, false);
  assert.equal(r.optedOut, true);
  assert.match(r.error, /opted out/i);
  assert.equal(fetchCalls.length, 0);
});

test('a Twilio 21610 marks the number, and the next send skips it before Twilio', async () => {
  const { notifications, fetchCalls, rows } = setup({ twilio: [unsubscribed] });
  const first = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(first.ok, false);
  assert.equal(first.errorCode, 21610);
  assert.equal(first.optedOut, true);
  assert.match(first.error, /21610/);
  assert.equal(fetchCalls.length, 1);
  assert.equal(rows.get(PHONE).method, 'twilio_21610');

  const second = await notifications.sendSmsNotification('555-123-0001', 'again');
  assert.equal(second.ok, false);
  assert.equal(second.optedOut, true);
  assert.equal(fetchCalls.length, 1, 'no second Twilio call');
});

test('other Twilio errors do not mark the number opted out', async () => {
  const other = { status: 400, json: { code: 21211, message: "Invalid 'To' Phone Number" } };
  const { notifications, rows } = setup({ twilio: [other, other] });
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, 21211);
  assert.equal(r.optedOut, undefined);
  assert.equal(rows.size, 0);
  const r2 = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(r2.ok, false);
  assert.equal(rows.size, 0, 'still sendable next time');
});

test('a non-JSON Twilio failure does not mark the number', async () => {
  const { notifications, rows } = setup({ twilio: [{ status: 503, json: 'Service Unavailable' }] });
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(r.ok, false);
  assert.equal(rows.size, 0);
});

test('a successful send is unchanged and writes nothing', async () => {
  const { notifications, rows, fetchCalls } = setup();
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi');
  assert.equal(r.ok, true);
  assert.equal(r.sid, 'SM1');
  assert.equal(fetchCalls.length, 1);
  assert.equal(rows.size, 0);
});

test('skipOptInCheck still sends (login code / opt-in prompt) but a 21610 answer is recorded', async () => {
  const rows = new Map([[PHONE, { opted_in: false, method: 'sms_keyword_stop' }]]);
  const { notifications, fetchCalls } = setup({ rows, twilio: [unsubscribed] });
  const r = await notifications.sendSmsNotification('555-123-0001', 'code', { skipOptInCheck: true });
  assert.equal(fetchCalls.length, 1);
  assert.equal(r.ok, false);
  assert.equal(r.optedOut, true);
  assert.equal(rows.get(PHONE).method, 'twilio_21610');
});

test('a message accepted then failed with 21610 (status poll) marks the number', async () => {
  const { notifications, rows } = setup({
    twilio: [
      { status: 201, json: { sid: 'SM9', status: 'queued' } },
      { status: 200, json: { status: 'failed', error_code: 21610 } },
    ],
  });
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi', { waitForStatus: true });
  assert.equal(r.ok, false);
  assert.equal(r.optedOut, true);
  assert.equal(r.errorCode, 21610);
  assert.equal(rows.get(PHONE).method, 'twilio_21610');
});

test('a message that failed for another reason (status poll) is not marked', async () => {
  const { notifications, rows } = setup({
    twilio: [
      { status: 201, json: { sid: 'SM9', status: 'queued' } },
      { status: 200, json: { status: 'undelivered', error_code: 30034 } },
    ],
  });
  const r = await notifications.sendSmsNotification('555-123-0001', 'hi', { waitForStatus: true });
  assert.equal(r.ok, false);
  assert.equal(r.optedOut, undefined);
  assert.match(r.error, /A2P 10DLC/);
  assert.equal(rows.size, 0);
});

test('START clears a 21610 mark (pending is not opted out)', async () => {
  const { optOut, rows } = setup();
  await optOut.recordTwilioSendFailure(PHONE, 21610);
  assert.equal(await optOut.isSmsNumberOptedOut(PHONE), true);
  const store = loadTsModule('lib/sms-opt-in-store.ts', {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => fakeAdmin(rows) },
    '@/lib/notifications': { formatPhoneE164: e164 },
  });
  await store.upsertSmsOptIn({ phone: PHONE, optedIn: false, method: 'sms_keyword_pending', pendingConfirm: true });
  assert.equal(await optOut.isSmsNumberOptedOut(PHONE), false);
});

test('inbound opt-out keywords: Twilio standard set, case and punctuation tolerant', () => {
  const { optOut } = setup();
  for (const body of ['STOP', 'stop', 'Stop.', ' StopAll ', 'CANCEL', 'unsubscribe', 'END', 'Quit', 'stop please']) {
    assert.equal(optOut.isStopKeyword(optOut.normalizeSmsKeyword(body)), true, body);
  }
  for (const body of ['START', 'YES', 'HELP', 'hello', 'stopping by', '']) {
    assert.equal(optOut.isStopKeyword(optOut.normalizeSmsKeyword(body)), false, body);
  }
});

test('every outbound SMS goes through sendSmsNotification; only OTP and the opt-in prompt skip the pre-check', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.next') continue;
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(rel);
    }
  };
  for (const d of ['app', 'lib', 'components']) walk(d);
  const rawSenders = files.filter((f) => /Messages\.json/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(rawSenders, [path.join('lib', 'notifications.ts')]);
  const skippers = files
    .filter((f) => /skipOptInCheck:\s*true/.test(fs.readFileSync(path.join(root, f), 'utf8')))
    .sort();
  assert.deepEqual(skippers, [path.join('app', 'api', 'sms', 'opt-in', 'route.ts'), path.join('lib', 'login-otp.ts')].sort());
});
