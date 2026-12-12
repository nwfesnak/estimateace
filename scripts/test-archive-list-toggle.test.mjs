import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = process.cwd();
function loadTsModule(relPath) {
  const src = fs.readFileSync(path.join(root, relPath), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out)(() => ({}), mod, mod.exports);
  return mod.exports;
}

const {
  archiveRowKind,
  filterArchivedForList,
  buildUnarchivePayload,
} = loadTsModule('lib/archive-list-filter.ts');

const rows = [
  { id: 'EST-1', invoiceNumber: 'EST-1', documentType: 'estimate', archived_at: '2026-12-01T00:00:00Z' },
  { id: 'est-2', invoicenumber: 'EST-2', documenttype: 'estimate', archived_at: '2026-12-05T00:00:00Z' },
  { id: 'INV-1', invoiceNumber: 'INV-1', documentType: 'invoice', archived_at: '2026-12-02T00:00:00Z' },
  { id: 'x-3', invoicenumber: 'INV-3', documenttype: 'invoice', archived_at: '2026-12-06T00:00:00Z' },
  { id: 'x-4', invoiceNumber: 'INV-4', archived_at: '2026-12-03T00:00:00Z' },
  { id: 'REC-9', invoiceNumber: 'REC-9', documentType: 'recurring_plan' },
  { id: 'INV-REC-2', invoiceNumber: 'INV-REC-2' },
  { id: 'SETTINGS-u1', jobName: '__settings__' },
  { id: 'p-1', profile: { _recurring: { purpose: 'client_recurring' } } },
];

test('archiveRowKind classifies estimates, invoices, and skips settings/recurring', () => {
  assert.equal(archiveRowKind(rows[0]), 'estimates');
  assert.equal(archiveRowKind(rows[1]), 'estimates');
  assert.equal(archiveRowKind(rows[2]), 'invoices');
  assert.equal(archiveRowKind(rows[3]), 'invoices');
  assert.equal(archiveRowKind(rows[4]), 'invoices'); // INV- prefix without documentType
  assert.equal(archiveRowKind(rows[5]), null);
  assert.equal(archiveRowKind(rows[6]), null); // legacy canceled recurring
  assert.equal(archiveRowKind(rows[7]), null);
  assert.equal(archiveRowKind(rows[8]), null);
  assert.equal(archiveRowKind(null), null);
});

test('filterArchivedForList returns only that kind, newest archived first, without mutating', () => {
  const copy = rows.slice();
  const est = filterArchivedForList(rows, 'estimates');
  assert.deepEqual(est.map((r) => r.id), ['est-2', 'EST-1']);
  const inv = filterArchivedForList(rows, 'invoices');
  assert.deepEqual(inv.map((r) => r.id), ['x-3', 'x-4', 'INV-1']);
  assert.deepEqual(rows, copy);
  assert.deepEqual(filterArchivedForList(null, 'estimates'), []);
  assert.deepEqual(filterArchivedForList(undefined, 'invoices'), []);
});

test('buildUnarchivePayload maps camelCase archive row and drops archived_at', () => {
  const row = {
    id: 'EST-7',
    user_id: 'owner-1',
    documentType: 'estimate',
    jobName: 'Deck',
    zipCode: '28202',
    phones: ['555'],
    invoiceNumber: 'EST-7',
    items: [{ d: 1 }],
    laborHours: '3',
    useHourlyLabor: false,
    isTaxExempt: 'true',
    photoUrls: 'one.jpg',
    profile: { a: 1 },
    archived_at: '2026-12-01T00:00:00Z',
  };
  const p = buildUnarchivePayload(row, 'fallback', '2026-12-11T00:00:00.000Z');
  assert.equal(p.id, 'EST-7');
  assert.equal(p.user_id, 'owner-1');
  assert.equal(p.jobName, 'Deck');
  assert.equal(p.zipCode, '28202');
  assert.deepEqual(p.phones, ['555']);
  assert.equal(p.laborHours, 3);
  assert.equal(p.useHourlyLabor, false);
  assert.equal(p.isTaxExempt, true);
  assert.deepEqual(p.photoUrls, ['one.jpg']);
  assert.deepEqual(p.profile, { a: 1 });
  assert.equal(p.paymentStatus, 'pending');
  assert.equal(p.updated_at, '2026-12-11T00:00:00.000Z');
  assert.equal('archived_at' in p, false);
});

test('buildUnarchivePayload maps lowercase archive columns and falls back to uid', () => {
  const row = {
    id: 'INV-8',
    documenttype: 'invoice',
    jobname: 'Gutters',
    zipcode: '28036',
    invoicenumber: 'INV-8',
    laborhours: '2',
    duedate: '2026-12-20',
    paymentstatus: 'pending',
    amountpaid: '0',
    receiptdetails: [],
  };
  const p = buildUnarchivePayload(row, 'owner-2', '2026-12-11T00:00:00.000Z');
  assert.equal(p.user_id, 'owner-2');
  assert.equal(p.documentType, 'invoice');
  assert.equal(p.jobName, 'Gutters');
  assert.equal(p.zipCode, '28036');
  assert.equal(p.invoiceNumber, 'INV-8');
  assert.equal(p.laborHours, 2);
  assert.equal(p.dueDate, '2026-12-20');
  assert.equal(p.amountPaid, 0);
  assert.deepEqual(p.emails, []);
  assert.equal(p.taxLabor, true);
});

test('dashboard wires the toggle into both lists and Unarchive reuses retrieveArchive', () => {
  const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
  assert.ok(page.includes('kind="estimates"\n                tab={estimatesListTab}'));
  assert.ok(page.includes('kind="invoices"\n                tab={invoicesListTab}'));
  const unarchive = page.match(/onUnarchive=\{\(row\) => void retrieveArchive\(row\)\}/g) || [];
  assert.equal(unarchive.length, 2);
  const panel = fs.readFileSync(path.join(root, 'components/ArchiveListToggle.tsx'), 'utf8');
  assert.ok(!/delete/i.test(panel.replace(/Nothing here is deleted\./g, '').replace(/No Delete here[^\n]*/g, '')));
  const preview = fs.readFileSync(path.join(root, 'app/preview/archive-estimates/page.tsx'), 'utf8');
  assert.ok(preview.includes("process.env.VERCEL_ENV === 'production'"));
});
