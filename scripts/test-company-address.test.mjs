// Run: node --test scripts/test-company-address.test.mjs
// Shared EstimateAce mailing address: present where it belongs, never a home address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CLIENT_ACTION_SECRET = process.env.CLIENT_ACTION_SECRET || 'test-secret-for-address';
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const A = await jiti.import(path.join(root, 'lib/company-address.ts'));
const L = await jiti.import(path.join(root, 'lib/lifecycle-emails.ts'));
const W = await jiti.import(path.join(root, 'lib/welcome-onboarding.ts'));
const T = await jiti.import(path.join(root, 'lib/trial-inactivity.ts'));

const ADDRESS = '631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117';
const HOME_CITY = ['Law', 'ton'].join('');
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'coverage',
  'shots',
  'ios',
  'android',
  'mobile',
]);

function walk(dir, acc = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx|js|mjs|md|php|html|css|txt|sql|json)$/i.test(ent.name)) acc.push(p);
    else if (ent.name === '.env.example') acc.push(p);
  }
  return acc;
}

test('shared constant is the Mooresville virtual mailbox, with the EstimateAce name line', () => {
  assert.equal(A.COMPANY_NAME, 'EstimateAce');
  assert.equal(A.COMPANY_POSTAL_ADDRESS, ADDRESS);
  assert.equal(A.COMPANY_POSTAL_BLOCK, `EstimateAce\n${ADDRESS}`);
  assert.match(A.companyPostalAddressHtml(), /EstimateAce<br>631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
});

test('day-1 and day-3 lifecycle emails include the address in HTML and text', () => {
  process.env.CLIENT_ACTION_SECRET = process.env.CLIENT_ACTION_SECRET || 'test-secret-for-address';
  for (const kind of L.LIFECYCLE_KINDS) {
    const m = L.buildLifecycleEmail(kind, {
      name: 'Pat',
      userId: 'aaaaaaaa-1111-4111-8111-111111111111',
      appUrl: 'https://app.estimateace.com',
    });
    assert.match(m.text, /EstimateAce\n631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
    assert.match(m.html, /EstimateAce<br>631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
    assert.doesNotMatch(m.text + m.html, new RegExp(HOME_CITY, 'i'));
  }
});

test('welcome and trial-inactivity emails include the address in HTML and text', () => {
  for (const m of [
    W.buildWelcomeEmail({ name: 'Pat' }),
    W.buildWelcomeEmail({ name: 'Pat', promo: '6mo' }),
    T.buildWarningEmail({
      email: 'pat@example.com',
      lastActiveAt: '2026-11-01T00:00:00Z',
      deleteAfter: '2026-12-01T00:00:00Z',
      signInUrl: 'https://app.estimateace.com/login',
    }),
    T.buildExportEmail({
      email: 'pat@example.com',
      warningSentAt: '2026-11-01T00:00:00Z',
      zipUrl: 'https://example.com/export.zip',
      filesIndexUrl: null,
      fileCount: 0,
      expiresAt: '2026-12-31T00:00:00Z',
      zipAttached: false,
      newTrialUrl: 'https://app.estimateace.com/signup',
    }),
  ]) {
    assert.match(m.text, new RegExp(ADDRESS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(m.html, new RegExp(ADDRESS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(m.text + m.html, new RegExp(HOME_CITY, 'i'));
  }
});

test('terms, privacy, and other legal pages show the mailing address', () => {
  const files = [
    'app/terms/page.tsx',
    'app/privacy/page.tsx',
    'app/contact/page.tsx',
    'app/delete-account/page.tsx',
    'app/sms/page.tsx',
    'app/sms/message-flow/page.tsx',
    'app/api/lifecycle/unsubscribe/route.ts',
  ];
  for (const f of files) {
    const src = readFileSync(path.join(root, f), 'utf8');
    assert.match(src, /CompanyMailingAddress|COMPANY_POSTAL_ADDRESS/, f);
  }
  // The address string itself lives in the shared constant; pages import it.
  const constant = readFileSync(path.join(root, 'lib/company-address.ts'), 'utf8');
  assert.match(constant, new RegExp(ADDRESS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('old home-address city token is absent from the repo', () => {
  const re = new RegExp(HOME_CITY, 'i');
  const hits = [];
  for (const file of walk(root)) {
    if (file.endsWith('package-lock.json')) continue;
    const src = readFileSync(file, 'utf8');
    if (re.test(src)) hits.push(path.relative(root, file));
  }
  assert.deepEqual(hits, [], `home-address token found in: ${hits.join(', ')}`);
});
