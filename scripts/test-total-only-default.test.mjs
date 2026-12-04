// New accounts start with line-item columns = "Total only" (description + total).
// Existing accounts with nothing saved keep "standard". Nothing is written to the DB.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const nodeRequire = createRequire(import.meta.url);
const root = process.cwd();
const cache = new Map();
function loadTsModule(relPath) {
  const full = path.join(root, relPath);
  if (cache.has(full)) return cache.get(full).exports;
  const out = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  cache.set(full, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      for (const ext of ['.ts', '.tsx']) {
        if (fs.existsSync(path.join(root, target + ext))) return loadTsModule(target + ext);
      }
    }
    return nodeRequire(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const lib = loadTsModule('lib/line-item-columns.ts');
const snap = loadTsModule('lib/job-settings-snapshot.ts');
const totals = loadTsModule('lib/document-totals.ts');
const optional = loadTsModule('lib/optional-line-items.ts');

const NEW = { createdAt: '2026-12-10T12:00:00Z' };
const OLD = { createdAt: '2026-11-01T12:00:00Z' };
const TOTAL_ONLY = { preset: 'price_only', qty: false, unit: false, unitPrice: false, total: true };
const flags = (c) => ({ qty: c.qty, unit: c.unit, unitPrice: c.unitPrice, total: c.total });

test('cutoff is Dec 4 2026 (after Nathan approved at 3:03 PM ET)', () => {
  const t = Date.parse(lib.NEW_ACCOUNT_TOTAL_ONLY_SINCE);
  assert.ok(t >= Date.parse('2026-12-04T20:03:00Z'), 'cutoff after approval');
  assert.ok(t < Date.parse('2026-12-05T05:00:00Z'), 'cutoff on Dec 4 ET');
});

test('new account, nothing saved → Total only on editor, PDF, client page and email', () => {
  const cols = lib.resolveLineItemColumns({}, {}, NEW);
  assert.deepEqual(cols, TOTAL_ONLY);
  for (const surface of ['pdf', 'client', 'email']) {
    assert.deepEqual(flags(lib.effectiveLineItemColumns(cols, surface)), {
      qty: false, unit: false, unitPrice: false, total: true,
    });
  }
  assert.equal(snap.buildNewJobSettingsSnapshot({}, NEW).lineItemColumns.preset, 'price_only');
});

test('existing account with no saved setting → unchanged (standard)', () => {
  assert.equal(lib.resolveLineItemColumns({}, {}, OLD).preset, 'standard');
  assert.equal(lib.resolveLineItemColumns({}, {}).preset, 'standard');
  assert.equal(lib.resolveLineItemColumns({}, {}, null).preset, 'standard');
  assert.equal(lib.resolveLineItemColumns({}, {}, { createdAt: 'garbage' }).preset, 'standard');
  assert.equal(snap.buildNewJobSettingsSnapshot({}, OLD).lineItemColumns.preset, 'standard');
  assert.equal(snap.DEFAULT_JOB_SETTINGS_SNAPSHOT.lineItemColumns.preset, 'standard');
});

test('crew login never infers the owner default (owner signup date unknown)', () => {
  assert.equal(lib.resolveLineItemColumns({}, {}, { ...NEW, isCrew: true }).preset, 'standard');
});

test('saved settings always win over the account-age default', () => {
  // new account explicitly chose Standard in settings
  assert.equal(
    lib.resolveLineItemColumns({}, { lineItemColumns: { preset: 'standard' } }, NEW).preset,
    'standard'
  );
  // existing account chose Total only
  assert.equal(
    lib.resolveLineItemColumns({}, { lineItemColumns: { preset: 'price_only' } }, OLD).preset,
    'price_only'
  );
});

test('per-estimate override: the estimate copy wins over company and account default', () => {
  const doc = { lineItemColumns: { preset: 'custom', qty: true, unit: true, unitPrice: false, total: true } };
  const cols = lib.resolveLineItemColumns(doc, { lineItemColumns: { preset: 'price_only' } }, NEW);
  assert.equal(cols.preset, 'custom');
  assert.deepEqual(flags(cols), { qty: true, unit: true, unitPrice: false, total: true });
  // an older estimate of a new account that saved "standard" keeps it
  assert.equal(
    snap.resolveJobSettingsFromDoc({ lineItemColumns: { preset: 'standard' } }, {}, NEW).lineItemColumns.preset,
    'standard'
  );
  // legacy estimate (no copy) of a new account → company → Total only
  assert.equal(snap.resolveJobSettingsFromDoc({}, {}, NEW).lineItemColumns.preset, 'price_only');
});

test('server helper: looks up owner created_at only when nothing is saved', async () => {
  let calls = 0;
  const admin = {
    auth: { admin: { getUserById: async () => { calls++; return { data: { user: { created_at: NEW.createdAt } } }; } } },
  };
  const a = await lib.loadOwnerLineItemColumnsAccount(admin, 'owner', {}, {});
  assert.equal(a.createdAt, NEW.createdAt);
  assert.equal(calls, 1);
  await lib.loadOwnerLineItemColumnsAccount(admin, 'owner', { lineItemColumns: { preset: 'standard' } }, {});
  await lib.loadOwnerLineItemColumnsAccount(admin, 'owner', {}, { lineItemColumns: { preset: 'standard' } });
  assert.equal(calls, 1, 'no auth lookup when a setting is saved');
  const broken = { auth: { admin: { getUserById: async () => { throw new Error('x'); } } } };
  assert.equal(await lib.loadOwnerLineItemColumnsAccount(broken, 'owner', {}, {}), null);
});

test('client document API passes the owner account to the resolver', () => {
  const route = src('app/api/client/document/route.ts');
  assert.ok(route.includes('loadOwnerLineItemColumnsAccount('));
  assert.ok(route.includes('resolveLineItemColumns(profile, settingsProfile, lineColsAccount)'));
});

// ---------- totals math for total-only lines ----------

test('total-only line: total typed directly (qty 1) → line, subtotal, grand total', () => {
  const items = [
    { id: 1, description: 'Deck build', qty: 1, unit: '', price: 2500, total: 2500 },
    { id: 2, description: 'Stain', qty: 1, unit: '', price: 450.5, total: 450.5 },
  ];
  assert.equal(optional.includedItemsSubtotal(items), 2950.5);
  assert.equal(
    totals.computeDocumentGrandTotal({ items, taxAmount: 206.54 }),
    3157.04
  );
});

test('total stored on the line wins over qty × price (hidden qty/price never drive totals)', () => {
  // qty hidden and stale (e.g. 0) — stored total still counts
  assert.equal(optional.lineMoney({ qty: 0, price: 0, total: 800 }), 800);
  assert.equal(totals.computeDocumentGrandTotal({ items: [{ qty: 0, price: 0, total: 800 }] }), 800);
});

test('toggling columns on/off only changes display flags, never item values', () => {
  const item = { id: 1, description: 'Roof', qty: 20, unit: 'SQ', price: 75, total: 1500 };
  const before = JSON.stringify(item);
  let cols = TOTAL_ONLY;
  cols = lib.columnsFromFlags({ qty: true, unit: true, unitPrice: true, total: true }); // turn on
  cols = lib.columnsFromFlags({ qty: false, unit: false, unitPrice: false, total: true }); // back to total only
  assert.equal(cols.preset, 'price_only');
  assert.equal(JSON.stringify(item), before);
  assert.equal(optional.lineMoney(item), 1500);
});

test('editor: Qty / Unit / Unit price inputs follow the estimate columns; Total always shown', () => {
  const page = src('app/page.tsx');
  assert.ok(page.includes('{editorLineCols.qty && ('));
  assert.ok(page.includes('{editorLineCols.unit && ('));
  assert.ok(page.includes('{editorLineCols.unitPrice && ('));
  assert.ok(page.includes('<LineItemColumnsQuickControl'));
  // editing Total with qty 0/blank stores qty 1
  assert.ok(page.includes('if (!(oldQty > 0)) updatedItem.qty = 1;'));
  // company profile blank default uses the account-age default
  assert.ok(page.includes('lineItemColumns: defaultLineItemColumnsForAccount(lineItemColumnsAccountRef.current)'));
});

test('no DB writes / migrations added for the default', () => {
  const l = src('lib/line-item-columns.ts');
  assert.ok(!/\.upsert\(|\.insert\(|\.update\(/.test(l));
});
