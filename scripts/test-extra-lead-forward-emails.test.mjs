// Extra lead notification emails (Profile → "Also send new leads to"). Mocked sender + in-memory
// Supabase only — no real emails, no database.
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

const L = loadTsModule('lib/lead-forward-emails.ts');
const src = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('validates email format', () => {
  assert.equal(L.isValidLeadEmail('office@example.com'), true);
  assert.equal(L.isValidLeadEmail('  Partner@Example.com '), true);
  for (const bad of ['', 'office', 'office@', '@example.com', 'a b@example.com', 'office@example', 'a@b.c d']) {
    assert.equal(L.isValidLeadEmail(bad), false, bad);
  }
  assert.equal(L.isValidLeadEmail(`${'a'.repeat(250)}@example.com`), false);
});

test('drops invalid entries and reports them', () => {
  const r = L.cleanExtraLeadForwardEmails(['office@example.com', 'nope', 42, null]);
  assert.deepEqual(r.emails, ['office@example.com']);
  assert.deepEqual(r.invalid, ['nope']);
});

test('de-duplicates, case-insensitively, including against the primary', () => {
  const r = L.cleanExtraLeadForwardEmails(
    ['Office@Example.com', 'office@example.com', ' OWNER@example.com ', 'partner@example.com'],
    'owner@example.com'
  );
  assert.deepEqual(r.emails, ['office@example.com', 'partner@example.com']);
  assert.equal(r.duplicates.length, 2);
});

test('caps the list at 5', () => {
  const many = Array.from({ length: 8 }, (_, i) => `p${i}@example.com`);
  const r = L.cleanExtraLeadForwardEmails(many);
  assert.equal(L.MAX_EXTRA_LEAD_FORWARD_EMAILS, 5);
  assert.equal(r.emails.length, 5);
  assert.equal(r.overLimit.length, 3);
});

test('accepts comma/semicolon separated strings and ignores junk types', () => {
  assert.deepEqual(
    L.cleanExtraLeadForwardEmails('a@example.com, b@example.com; c@example.com').emails,
    ['a@example.com', 'b@example.com', 'c@example.com']
  );
  assert.deepEqual(L.cleanExtraLeadForwardEmails(undefined).emails, []);
  assert.deepEqual(L.cleanExtraLeadForwardEmails({ x: 1 }).emails, []);
  assert.deepEqual(L.extraLeadForwardEmailsFromProfile(null), []);
  assert.deepEqual(L.extraLeadForwardEmailsFromProfile({}), []);
});

test('recipient list building excludes the primary and missing key gives none', () => {
  const profile = { leadForwardExtraEmails: ['owner@example.com', 'office@example.com', 'bad'] };
  assert.deepEqual(L.buildExtraLeadRecipients(profile, 'OWNER@example.com'), ['office@example.com']);
  assert.deepEqual(L.buildExtraLeadRecipients({ email: 'owner@example.com' }, 'owner@example.com'), []);
});

test('sender: primary first with unchanged args, extras separately, bad extra isolated', async () => {
  const calls = [];
  const send = async (to, subject, text, options) => {
    calls.push({ to, subject, text, options });
    if (to === 'throws@example.com') throw new Error('boom');
    if (to === 'rejects@example.com') return { ok: false, error: 'Invalid email address' };
    return { ok: true };
  };
  const r = await L.sendLeadEmailWithExtras({
    send,
    primary: 'owner@example.com',
    extras: ['throws@example.com', 'rejects@example.com', 'office@example.com'],
    subject: 'S',
    text: 'T',
    options: { companyName: 'Demo Co' },
  });
  assert.equal(calls[0].to, 'owner@example.com');
  assert.deepEqual(calls[0], { to: 'owner@example.com', subject: 'S', text: 'T', options: { companyName: 'Demo Co' } });
  assert.equal(calls.length, 4);
  assert.equal(r.primarySent, true);
  assert.deepEqual(r.extrasSent, ['office@example.com']);
  assert.deepEqual(r.extrasFailed, ['throws@example.com', 'rejects@example.com']);
});

test('sender: extra failure never stops the primary, and a primary throw still propagates', async () => {
  const calls = [];
  const send = async (to) => {
    calls.push(to);
    if (to === 'owner@example.com') throw new Error('primary down');
    return { ok: true };
  };
  await assert.rejects(
    L.sendLeadEmailWithExtras({ send, primary: 'owner@example.com', extras: ['office@example.com'], subject: 'S', text: 'T' }),
    /primary down/
  );
  assert.deepEqual(calls, ['owner@example.com', 'office@example.com']);
});

// ---- appendReceptionistLead with mocked admin + mocked email sender ----
const OWNER = '4bcf4c61-0000-4000-8000-000000000001';

function setup(profile) {
  const state = { profile: structuredClone(profile), emails: [], sms: [], upserts: 0 };
  const admin = {
    from() {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { profile: structuredClone(state.profile) }, error: null }),
        upsert: async (row) => {
          state.upserts++;
          state.profile = structuredClone(row.profile);
          return { error: null };
        },
      };
      return q;
    },
  };
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/notifications': {
      sendEmailNotification: async (to, subject, text, options) => {
        state.emails.push({ to, subject, text, options });
        if (to === 'throws@example.com') throw new Error('boom');
        if (to === 'rejects@example.com') return { ok: false, error: 'bad' };
        return { ok: true };
      },
      sendSmsNotification: async (to) => (state.sms.push(to), { ok: true }),
      formatPhoneE164: () => null,
    },
  };
  const mod = loadTsModule('lib/receptionist-leads.ts', mocks);
  return { state, mod };
}

const lead = (id) => ({ userId: OWNER, id, callerName: 'Jane', callerPhone: '555-0100', summary: 'Leaky faucet' });

test('no extra addresses: exactly one email to the notify email (today\'s behavior)', async () => {
  const { state, mod } = setup({
    company: 'Demo Co',
    email: 'account@example.com',
    aiReceptionist: { notifyEmail: 'owner@example.com' },
  });
  const res = await mod.appendReceptionistLead(lead('call-1'));
  assert.equal(state.emails.length, 1);
  assert.equal(state.emails[0].to, 'owner@example.com');
  assert.equal(state.emails[0].subject, 'New AI Receptionist lead — Demo Co');
  assert.deepEqual(state.emails[0].options, { companyName: 'Demo Co' });
  assert.equal(res.notified, true);
});

test('no extra addresses and no notify email: falls back to account email, one send', async () => {
  const { state, mod } = setup({ company: 'Demo Co', email: 'account@example.com', leadForwardExtraEmails: [] });
  await mod.appendReceptionistLead(lead('call-2'));
  assert.deepEqual(state.emails.map((e) => e.to), ['account@example.com']);
});

test('extra addresses: primary unchanged, each extra gets its own copy', async () => {
  const { state, mod } = setup({
    company: 'Demo Co',
    aiReceptionist: { notifyEmail: 'owner@example.com' },
    leadForwardExtraEmails: ['office@example.com', 'OWNER@example.com', 'partner@example.com', 'office@example.com'],
  });
  await mod.appendReceptionistLead(lead('call-3'));
  assert.deepEqual(state.emails.map((e) => e.to), ['owner@example.com', 'office@example.com', 'partner@example.com']);
  assert.equal(state.emails[1].subject, state.emails[0].subject);
  assert.equal(state.emails[1].text, state.emails[0].text);
});

test('a bad extra address does not block the primary or other extras', async () => {
  const { state, mod } = setup({
    company: 'Demo Co',
    aiReceptionist: { notifyEmail: 'owner@example.com' },
    leadForwardExtraEmails: ['throws@example.com', 'rejects@example.com', 'office@example.com'],
  });
  const res = await mod.appendReceptionistLead(lead('call-4'));
  assert.equal(state.emails[0].to, 'owner@example.com');
  assert.deepEqual(state.emails.map((e) => e.to).slice(1), ['throws@example.com', 'rejects@example.com', 'office@example.com']);
  assert.equal(res.notified, true);
});

test('repeat lead (same id) is not re-sent to anyone', async () => {
  const { state, mod } = setup({
    company: 'Demo Co',
    aiReceptionist: { notifyEmail: 'owner@example.com' },
    leadForwardExtraEmails: ['office@example.com'],
  });
  await mod.appendReceptionistLead(lead('call-5'));
  await mod.appendReceptionistLead(lead('call-5'));
  assert.equal(state.emails.length, 2);
});

test('wiring: Profile renders the component, preview is 404 in production, crew redaction hides the key', () => {
  assert.match(src('app/page.tsx'), /<ExtraLeadForwardEmails workspaceUserId=\{workspaceUserId\} \/>/);
  assert.match(src('app/preview/extra-lead-emails/page.tsx'), /VERCEL_ENV === 'production'\) notFound\(\)/);
  assert.match(src('lib/crew-redaction.ts'), /'leadForwardExtraEmails'/);
  assert.match(src('components/ExtraLeadForwardEmails.tsx'), /LEAD_FORWARD_EXTRA_EMAILS_KEY\]: next/);
});
