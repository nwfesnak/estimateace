// Estimate email/text: the "Deposit due" line must come from the SAVED estimate (the same source as
// /client/approve), and a text that fails must be reported as a failure, not as "sent".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const root = process.cwd();

function loadTsModule(relPath, mocks = {}, sourceOverride, moduleCache = new Map()) {
  const full = path.join(root, relPath);
  const cacheKey = sourceOverride === undefined ? full : null;
  if (cacheKey && moduleCache.has(cacheKey)) return moduleCache.get(cacheKey).exports;
  const src = sourceOverride ?? fs.readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  if (cacheKey) moduleCache.set(cacheKey, mod);
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/') || spec.startsWith('.')) {
      const target = spec.startsWith('@/')
        ? path.join(root, spec.slice(2))
        : path.resolve(path.dirname(full), spec);
      for (const c of [target + '.ts', target + '.tsx', path.join(target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks, undefined, moduleCache);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', transpiled)(localRequire, mod, mod.exports);
  return mod.exports;
}

const OWNER = 'owner-1';

/** Tiny in-memory stand-in for the Supabase client: from().select().eq()...maybeSingle(). */
function fakeAdmin(rows) {
  return {
    from(table) {
      assert.equal(table, 'estimates');
      const filters = [];
      const q = {
        select: () => q,
        eq: (col, val) => (filters.push([col, val]), q),
        order: () => q,
        limit: () => q,
        maybeSingle: async () => {
          const hit = rows.find((r) => filters.every(([c, v]) => r[c] === v));
          return { data: hit ? { ...hit } : null, error: null };
        },
      };
      return q;
    },
  };
}

/** Run the real send route with only the I/O edges replaced. */
async function runSend({ rows, body, sms = () => ({ ok: true, sid: 'SM1', status: 'queued' }), routeSource }) {
  const sentEmails = [];
  const smsCalls = [];
  const mocks = {
    'next/server': {
      NextResponse: {
        json: (data, init) => ({ status: init?.status ?? 200, data }),
      },
    },
    '@/lib/workspace': {
      requireWorkspaceOwner: async () => ({ ownerUserId: OWNER, isCrew: false }),
      crewPermissionDeniedResponse: () => ({ status: 403, data: {} }),
    },
    '@/lib/crew-tab-access': { crewCanWriteDocumentRow: () => true },
    '@/lib/crew-access': { overlayStoredDocumentForCrewSend: async () => {} },
    '@/lib/supabase/auth-user': {
      getUserFromRequest: async () => ({ user: { id: OWNER, email_confirmed_at: 'x' } }),
    },
    '@/lib/supabase/admin': { getSupabaseAdmin: () => fakeAdmin(rows) },
    '@/lib/billing-access': { enforceAppAccess: async () => null },
    '@/lib/send-guard': { guardUserSends: async () => null },
    '@/lib/client-action-token': { createClientActionToken: () => 'tok' },
    '@/lib/stripe-server': { getAppUrl: () => 'https://app.test' },
    '@/lib/notifications': {
      sendEmailNotification: async (to, subject, text, opts) => {
        sentEmails.push({ to, subject, text, html: opts.html });
        return { ok: true };
      },
      sendSmsNotification: async (phone, text, opts) => {
        smsCalls.push({ phone, text, opts });
        return sms(phone);
      },
    },
  };
  const route = loadTsModule('app/api/documents/send/route.ts', mocks, routeSource);
  const res = await route.POST({
    url: 'https://app.test/api/documents/send',
    json: async () => body,
  });
  return { res, sentEmails, smsCalls };
}

const baseBody = {
  emails: ['client@example.com'],
  phones: [],
  documentType: 'estimate',
  invoiceNumber: 'EST-1',
  jobName: 'Driveway wash',
  company: 'Oasis Pressure Wash',
  grandTotal: 1000,
  amountPaid: 0,
  items: [{ id: 1, description: 'Wash', qty: 1, unit: 'ea', price: 1000, total: 1000 }],
  // the editor still holds the OLD company default
  depositPercent: 10,
  showDepositOnApproval: true,
  depositMinimumAmount: 0,
};

const savedEstimate = (profile) => ({ id: 'EST-1', user_id: OWNER, invoiceNumber: 'EST-1', profile });
const settingsRow = (profile) => ({ id: `SETTINGS-${OWNER}`, user_id: OWNER, profile });

test('email deposit follows the saved estimate (what /client/approve shows), not the stale editor copy', async () => {
  const rows = [
    savedEstimate({ depositPercentage: 50, showDepositOnApproval: true, _jobSettingsSnapshottedAt: 't' }),
    settingsRow({ depositPercentage: 50 }),
  ];
  const { res, sentEmails } = await runSend({ rows, body: baseBody });
  assert.equal(res.status, 200);
  const html = sentEmails[0].html;
  assert.match(html, /Deposit due/);
  assert.match(html, /\$500\.00/);
  assert.doesNotMatch(html, /\$100\.00/);
  assert.match(sentEmails[0].text, /500\.00/);
});

test('an estimate saved at 10% keeps showing 10% in the email even if the company default is now 50%', async () => {
  const rows = [
    savedEstimate({ depositPercentage: 10, _jobSettingsSnapshottedAt: 't' }),
    settingsRow({ depositPercentage: 50 }),
  ];
  const { sentEmails } = await runSend({ rows, body: { ...baseBody, depositPercent: 50 } });
  assert.match(sentEmails[0].html, /\$100\.00/);
  assert.doesNotMatch(sentEmails[0].html, /\$500\.00/);
});

test('legacy saved estimate without a deposit falls back to the company settings, like the approve page', async () => {
  const rows = [savedEstimate({}), settingsRow({ depositPercentage: 25 })];
  const { sentEmails } = await runSend({ rows, body: baseBody });
  assert.match(sentEmails[0].html, /\$250\.00/);
});

test('deposit switched off on the saved estimate: the email asks for the total, not a deposit', async () => {
  const rows = [savedEstimate({ depositPercentage: 50, showDepositOnApproval: false, _jobSettingsSnapshottedAt: 't' })];
  const { sentEmails } = await runSend({ rows, body: baseBody });
  assert.doesNotMatch(sentEmails[0].html, /Deposit due/);
  assert.match(sentEmails[0].html, /Total due/);
});

test('a draft that is not saved yet uses the editor values', async () => {
  const { sentEmails } = await runSend({ rows: [], body: { ...baseBody, depositPercent: 30 } });
  assert.match(sentEmails[0].html, /Deposit due/);
  assert.match(sentEmails[0].html, /\$300\.00/);
});

test('another contractor\'s estimate with the same number is never read', async () => {
  const rows = [{ ...savedEstimate({ depositPercentage: 90, _jobSettingsSnapshottedAt: 't' }), user_id: 'someone-else' }];
  const { sentEmails } = await runSend({ rows, body: baseBody });
  assert.match(sentEmails[0].html, /\$100\.00/);
});

// ── texts ──────────────────────────────────────────────────────────────────────────────────
test('texts wait for the delivery status so a queued-then-failed text is not reported as sent', async () => {
  const { smsCalls } = await runSend({ rows: [], body: { ...baseBody, emails: [], phones: ['(555) 123-4567'] } });
  assert.equal(smsCalls.length, 1);
  assert.equal(smsCalls[0].opts?.waitForStatus, true);
});

test('opted-out number (Twilio 21610): response lists the failure with a plain reason; email still goes', async () => {
  const { res, sentEmails } = await runSend({
    rows: [],
    body: { ...baseBody, phones: ['5551234567'] },
    sms: () => ({ ok: false, error: 'SMS failed.', optedOut: true, errorCode: 21610 }),
  });
  assert.equal(res.status, 200);
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(res.data.smsSent, []);
  assert.equal(res.data.smsFailures.length, 1);
  assert.equal(res.data.smsFailures[0].optedOut, true);
  assert.match(res.data.smsFailures[0].error, /replied STOP/);
  assert.match(res.data.errors[0], /Text to 5551234567 not sent/);
});

test('text-only send that fails is an error response, not success', async () => {
  const { res } = await runSend({
    rows: [],
    body: { ...baseBody, emails: [], phones: ['5551234567'] },
    sms: () => ({ ok: false, error: 'SMS undelivered. Carrier filtered the message as spam (Twilio error 30007).', errorCode: 30007 }),
  });
  assert.equal(res.status, 502);
  assert.match(res.data.error, /not sent/);
});

test('several numbers: each result is reported on its own', async () => {
  const { res } = await runSend({
    rows: [],
    body: { ...baseBody, emails: [], phones: ['5551234567', '5559876543'] },
    sms: (p) => (p === '5551234567' ? { ok: true } : { ok: false, error: 'bad' }),
  });
  assert.deepEqual(res.data.smsSent, ['5551234567']);
  assert.equal(res.data.smsFailures[0].phone, '5559876543');
});

// ── editor wiring ──────────────────────────────────────────────────────────────────────────
const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');

test('Send Now applies pending Profile settings and saves BEFORE the request; failures are not under a green check', () => {
  const send = page.slice(page.indexOf("fetch('/api/documents/send'") - 3500, page.indexOf("fetch('/api/documents/send'") + 7500);
  assert.match(send, /applyPendingJobSettings\(\)/);
  assert.match(send, /await saveToDB\(\{\s*quiet: true,\s*jobRenderings,/);
  assert.doesNotMatch(send, /void saveToDB\(\{\s*quiet: true,\s*jobRenderings/);
  assert.match(send, /depositPercent: Number\(sendSettings\.depositPercentage\)/);
  assert.match(send, /was only partly sent/);
  assert.match(send, /NOT sent:/);
  assert.doesNotMatch(send, /Some failed:/);
});

test('Profile deposit change on an unsaved draft with content reaches the editor copy', () => {
  const prof = page.slice(page.indexOf('const saveProfileSettings = async'), page.indexOf('const saveEstimateBreakdownSettings'));
  assert.match(prof, /else if \(!loadedDocNumberRef\.current && !freshDocumentRef\.current\)/);
});
