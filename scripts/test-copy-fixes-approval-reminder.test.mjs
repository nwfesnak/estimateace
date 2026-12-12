// Copy fixes: recurring approval email heading matches the "Review and approve" button,
// and the dashboard Invoices card reflects the Profile automatic invoice reminder schedule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, cache = new Map()) {
  const full = path.join(root, relPath);
  if (cache.has(full)) return cache.get(full).exports;
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  cache.set(full, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/') || spec.startsWith('.')) {
      const target = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(full), spec);
      for (const c of [target + '.ts', target + '.tsx', path.join(target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), cache);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { invoiceDashboardReminderText } = loadTsModule('lib/invoice-reminders.ts');

const tail =
  'A card payment that logs itself stops the reminders. For cash, Venmo, Zelle, or check, mark the invoice paid when you receive the money.';

test('Invoices card default (missing/unknown setting) keeps the original every 2 days text', () => {
  const expected = 'After an invoice is sent, the client gets a reminder email and text every 2 days. ' + tail;
  for (const v of [undefined, null, '', 'abc', 3, 5]) assert.equal(invoiceDashboardReminderText(v), expected);
});

test('Invoices card follows every 2, 4, and 6 day choices (numbers or strings)', () => {
  for (const d of [2, 4, 6]) {
    const expected = 'After an invoice is sent, the client gets a reminder email and text every ' + d + ' days. ' + tail;
    assert.equal(invoiceDashboardReminderText(d), expected);
    assert.equal(invoiceDashboardReminderText(String(d)), expected);
  }
});

test('Invoices card says follow-ups are off when Profile is "Only when I click Send"', () => {
  const txt = invoiceDashboardReminderText(0);
  assert.match(txt, /Automatic follow-up reminders are off/);
  assert.match(txt, /only when you click Send/);
  assert.doesNotMatch(txt, /every \d+ days/);
  assert.equal(invoiceDashboardReminderText('0'), txt);
  assert.ok(txt.endsWith(tail));
});

test('dashboard Invoices card renders the configured schedule, not a hardcoded "every 2 days"', () => {
  const page = read('app/page.tsx');
  assert.ok(page.includes('{invoiceDashboardReminderText(profile.invoiceReminderDays)}'));
  assert.ok(!page.includes('reminder email and text every 2 days.'));
});

test('recurring approval email heading, subject, and plain text match the "Review and approve" button', () => {
  const src = read('lib/recurring-services.ts');
  assert.ok(!src.includes('>Approve recurring charges</h1>'));
  assert.ok(src.includes('>Review and approve your recurring service</h1>'));
  const btn = src.indexOf('escape(clientLink)');
  assert.ok(btn > 0);
  assert.match(src.slice(btn, btn + 400), /Review and approve\s*<\/a>/);
  assert.ok(src.includes('please review and approve recurring'));
  const subjectLine = src.split('\n').find((l) => l.includes('const subject ='));
  assert.ok(subjectLine && !subjectLine.includes('please approve recurring'));
  assert.ok(src.includes('is asking you to review and approve a recurring service charge.'));
  assert.ok(src.includes("'Review and approve here:',"));
  assert.ok(!src.includes("'Approve and set up payment here:',"));
});
