// Run: npm run test:line-item-columns
// Company Profile "Line item columns clients see": presets/custom, per-surface effect,
// per-estimate snapshot (#107/#108 pattern), and wiring on every client-facing surface.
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
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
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
const money = (n) => `$${Number(n).toFixed(2)}`;

const PRICE_ONLY = { qty: false, unit: false, unitPrice: false, total: true };
const ALL = { qty: true, unit: true, unitPrice: true, total: true };
const flagsOf = (c) => ({ qty: c.qty, unit: c.unit, unitPrice: c.unitPrice, total: c.total });

// ---------- defaults / normalization ----------

test('missing or invalid setting = standard (today\'s behavior) on every surface', () => {
  for (const raw of [undefined, null, 'x', 5, [], {}, { preset: 'bogus', total: false }]) {
    const cols = lib.normalizeLineItemColumns(raw);
    assert.equal(cols.preset, 'standard');
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns(raw, 'pdf')), ALL);
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns(raw, 'client')), PRICE_ONLY);
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns(raw, 'email')), PRICE_ONLY);
  }
});

test('price_only: total only everywhere; price_per_unit: qty, unit, unit price, total everywhere', () => {
  for (const surface of ['pdf', 'client', 'email']) {
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns({ preset: 'price_only' }, surface)), PRICE_ONLY);
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns({ preset: 'price_per_unit' }, surface)), ALL);
  }
});

test('custom honors each checkbox independently; a preset ignores stray flags', () => {
  const custom = { preset: 'custom', qty: true, unit: false, unitPrice: true, total: false };
  for (const surface of ['pdf', 'client', 'email']) {
    assert.deepEqual(flagsOf(lib.effectiveLineItemColumns(custom, surface)), {
      qty: true, unit: false, unitPrice: true, total: false,
    });
  }
  assert.deepEqual(
    flagsOf(lib.normalizeLineItemColumns({ preset: 'price_only', qty: true, unitPrice: true })),
    PRICE_ONLY
  );
  // all four unchecked is allowed (lump-sum look: descriptions only + totals section)
  const none = lib.normalizeLineItemColumns({ preset: 'custom' });
  assert.deepEqual(flagsOf(none), { qty: false, unit: false, unitPrice: false, total: false });
});

test('columnsFromFlags snaps checkbox combos to presets, otherwise custom', () => {
  assert.equal(lib.columnsFromFlags(PRICE_ONLY).preset, 'price_only');
  assert.equal(lib.columnsFromFlags(ALL).preset, 'price_per_unit');
  const c = lib.columnsFromFlags({ qty: false, unit: true, unitPrice: true, total: true });
  assert.equal(c.preset, 'custom');
  assert.deepEqual(flagsOf(c), { qty: false, unit: true, unitPrice: true, total: true });
  assert.equal(lib.columnsForPreset('price_only').total, true);
  assert.equal(lib.columnsForPreset('price_only').qty, false);
});

// ---------- detail text ----------

test('detail text: qty × price per sq ft, and each partial combination', () => {
  const item = { qty: 120, unit: 'SF', price: 4.5 };
  assert.equal(lib.lineItemDetailText(item, ALL, money), '120 SF × $4.50/SF');
  assert.equal(lib.lineItemDetailText(item, PRICE_ONLY, money), '');
  assert.equal(lib.lineItemDetailText(item, { qty: true, unit: true, unitPrice: false, total: true }, money), '120 SF');
  assert.equal(lib.lineItemDetailText(item, { qty: false, unit: true, unitPrice: true, total: true }, money), '$4.50/SF');
  assert.equal(lib.lineItemDetailText(item, { qty: true, unit: false, unitPrice: true, total: true }, money), '120 × $4.50');
  assert.equal(lib.lineItemDetailText(item, { qty: true, unit: false, unitPrice: false, total: true }, money), 'Qty 120');
  assert.equal(lib.lineItemDetailText(item, { qty: false, unit: true, unitPrice: false, total: true }, money), 'SF');
  // measured line with no price: no "× $0.00" noise
  assert.equal(lib.lineItemDetailText({ qty: 2, unit: '', price: 0 }, ALL, money), 'Qty 2');
  assert.equal(lib.lineItemDetailText({ qty: 2.5, unit: 'hr', price: 80 }, ALL, money), '2.5 hr × $80.00/hr');
});

test('qty-1 lump-sum each lines hide the detail line (client/email) and blank PDF unit cells', () => {
  const lump = { qty: 1, unit: 'ea', price: 850 };
  assert.equal(lib.isLumpSumEachLine(lump), true);
  assert.equal(lib.isLumpSumEachLine({ qty: 1, unit: '', price: 850 }), true);
  assert.equal(lib.isLumpSumEachLine({ qty: 1.0, unit: 'EA.', price: 850 }), true);
  for (const unit of ['each', 'pc', 'pcs', 'piece', 'item', 'units', 'ls', 'lump sum', 'job', '  ea  ']) {
    assert.equal(lib.isLumpSumEachLine({ qty: 1, unit }), true, unit);
  }
  // not lump-sum: measured units, qty other than 1
  assert.equal(lib.isLumpSumEachLine({ qty: 1, unit: 'SF' }), false);
  assert.equal(lib.isLumpSumEachLine({ qty: 1, unit: 'hr' }), false);
  assert.equal(lib.isLumpSumEachLine({ qty: 1, unit: 'LF' }), false);
  assert.equal(lib.isLumpSumEachLine({ qty: 2, unit: 'ea' }), false);
  assert.equal(lib.isLumpSumEachLine({ qty: 1.5, unit: '' }), false);
  assert.equal(lib.isLumpSumEachLine({ qty: 120, unit: 'SF' }), false);

  // client page / email: skip the detail line entirely (price per unit and custom)
  assert.equal(lib.lineItemDetailText(lump, ALL, money), '');
  assert.equal(lib.lineItemDetailText({ qty: 1, unit: '', price: 850 }, ALL, money), '');
  assert.equal(
    lib.lineItemDetailText(lump, { qty: false, unit: false, unitPrice: true, total: true }, money),
    ''
  );
  // still show detail for a measured qty-1 line or a qty-2 each line
  assert.equal(lib.lineItemDetailText({ qty: 1, unit: 'SF', price: 4.5 }, ALL, money), '1 SF × $4.50/SF');
  assert.equal(lib.lineItemDetailText({ qty: 2, unit: 'ea', price: 50 }, ALL, money), '2 ea × $50.00/ea');
  // Price only never had a detail line
  assert.equal(lib.lineItemDetailText(lump, PRICE_ONLY, money), '');

  // PDF: Price per unit / Custom leave qty, unit and unit-price cells blank; total still shows
  assert.equal(lib.omitLumpSumUnitBreakdown(lump, 'price_per_unit'), true);
  assert.equal(lib.omitLumpSumUnitBreakdown(lump, 'custom'), true);
  assert.equal(lib.omitLumpSumUnitBreakdown(lump, 'standard'), false);
  assert.equal(lib.omitLumpSumUnitBreakdown(lump, 'price_only'), false);
  assert.equal(lib.omitLumpSumUnitBreakdown({ qty: 120, unit: 'SF' }, 'price_per_unit'), false);
});

// ---------- resolution + per-estimate snapshot ----------

test('estimate copy wins; legacy estimate falls back to company default, then standard', () => {
  const company = { lineItemColumns: { preset: 'price_only' } };
  assert.equal(lib.resolveLineItemColumns({}, {}).preset, 'standard');
  assert.equal(lib.resolveLineItemColumns({}, company).preset, 'price_only');
  assert.equal(
    lib.resolveLineItemColumns({ lineItemColumns: { preset: 'price_per_unit' } }, company).preset,
    'price_per_unit'
  );
  // a garbage estimate value does not mask the company default
  assert.equal(lib.resolveLineItemColumns({ lineItemColumns: { preset: 'zzz' } }, company).preset, 'price_only');
});

test('job snapshot: new estimates copy the company setting; default is standard', () => {
  assert.equal(snap.DEFAULT_JOB_SETTINGS_SNAPSHOT.lineItemColumns.preset, 'standard');
  assert.equal(snap.buildNewJobSettingsSnapshot({}).lineItemColumns.preset, 'standard');
  const s = snap.buildNewJobSettingsSnapshot({ lineItemColumns: { preset: 'price_only' } });
  assert.equal(s.lineItemColumns.preset, 'price_only');
});

test('an estimate keeps its own copy when the company default changes later', () => {
  const doc = { ...snap.buildNewJobSettingsSnapshot({ lineItemColumns: { preset: 'price_only' } }), _jobSettingsSnapshottedAt: 'x' };
  const reopened = snap.resolveJobSettingsFromDoc(doc, { lineItemColumns: { preset: 'price_per_unit' } });
  assert.equal(reopened.lineItemColumns.preset, 'price_only');
});

test('lineItemColumns is a synced per-estimate key (Save Estimate / Save Profile apply it)', () => {
  assert.ok(snap.JOB_SETTINGS_SYNC_KEYS.includes('lineItemColumns'));
  const job = snap.buildNewJobSettingsSnapshot({});
  // Settings changed while the estimate is open -> pending change for Save Estimate
  const prevGlobal = {};
  const nextGlobal = { lineItemColumns: { preset: 'price_only' } };
  const changes = snap.diffGlobalSettingsForJob(prevGlobal, nextGlobal, job);
  assert.deepEqual(Object.keys(changes), ['lineItemColumns']);
  assert.equal(changes.lineItemColumns.preset, 'price_only');
  const saved = snap.applyJobSettingsChanges(job, changes);
  assert.equal(saved.lineItemColumns.preset, 'price_only');
  assert.equal(saved.depositPercentage, job.depositPercentage); // nothing else moves
  // Save Profile -> open estimate brought in line
  const viaProfile = snap.profileSettingsDifferingFromJob(nextGlobal, job);
  assert.deepEqual(Object.keys(viaProfile), ['lineItemColumns']);
  // already matching -> no change
  assert.deepEqual(snap.profileSettingsDifferingFromJob(nextGlobal, saved), {});
  // saving an old estimate without touching the setting changes nothing
  assert.deepEqual(snap.diffGlobalSettingsForJob(nextGlobal, nextGlobal, saved), {});
});

test('equivalent spellings of the same setting are not a change', () => {
  const job = snap.buildNewJobSettingsSnapshot({});
  assert.deepEqual(snap.profileSettingsDifferingFromJob({ lineItemColumns: { preset: 'standard', qty: false } }, job), {});
  assert.deepEqual(snap.profileSettingsDifferingFromJob({}, job), {});
});

// ---------- Profile UI component ----------

test('Profile setting renders presets, the four checkboxes and a live preview', () => {
  const React = nodeRequire('react');
  const { renderToStaticMarkup } = nodeRequire('react-dom/server');
  const { LineItemColumnsSetting } = loadTsModule('components/LineItemColumnsSetting.tsx');
  const html = (value) => renderToStaticMarkup(React.createElement(LineItemColumnsSetting, { value, onChange() {} }));
  const preview0 = (h) => h.slice(h.indexOf('data-testid="line-item-columns-preview"'));
  const std = html(undefined);
  for (const id of ['standard', 'price_only', 'price_per_unit', 'custom']) {
    assert.ok(std.includes(`data-testid="line-item-columns-${id}"`), id);
  }
  for (const k of ['qty', 'unit', 'unitPrice', 'total']) {
    assert.ok(std.includes(`data-testid="line-item-columns-check-${k}"`), k);
  }
  assert.ok(preview0(std).includes('$540.00') && !preview0(std).includes('120 SF'), 'standard preview = total only');
  const preview = (h) => h.slice(h.indexOf('data-testid="line-item-columns-preview"'));
  const per = preview(html({ preset: 'price_per_unit' }));
  assert.ok(per.includes('120 SF × $4.50/SF') && per.includes('$540.00'));
  const only = preview(html({ preset: 'price_only' }));
  assert.ok(only.includes('$540.00') && !only.includes('4.50') && !only.includes('120'));
});

// ---------- wiring (every client-facing surface) ----------

test('stored in existing profile JSON: no migration, no new column', () => {
  const sb = fs.existsSync(path.join(root, 'supabase')) ? fs.readdirSync(path.join(root, 'supabase'), { recursive: true }).map(String) : [];
  assert.ok(!sb.some((f) => /line.?item.?col/i.test(f)));
  const page = src('app/page.tsx');
  assert.ok(/lineItemColumns: normalizeLineItemColumns\(full\.lineItemColumns\)/.test(page), 'safe profile snapshot carries it');
  assert.ok(/lineItemColumns: normalizeLineItemColumns\(nextProfile\.lineItemColumns\)/.test(page), 'device cache carries it');
});

test('PDF / print view: both document tables toggle columns; editor table untouched', () => {
  const page = src('app/page.tsx');
  assert.equal((page.match(/getPdfLineItemColumns\(\)\.qty && <th/g) || []).length, 2);
  assert.equal((page.match(/getPdfLineItemColumns\(\)\.unitPrice && <th/g) || []).length, 2);
  assert.equal((page.match(/getPdfLineItemColumns\(\)\.total && <th/g) || []).length, 2);
  assert.equal((page.match(/getPdfLineItemColumns\(\)\.qty && \(/g) || []).length, 2);
  assert.equal((page.match(/getPdfLineItemColumns\(\)\.total && <td/g) || []).length, 2);
  assert.ok(/getPdfLineItemColumns = \(\) => effectiveLineItemColumns\(getJobLineItemColumns\(\), 'pdf'\)/.test(page));
  // qty / unit / unit-price cells go blank on lump-sum each lines (Price per unit + Custom); total stays
  assert.equal((page.match(/omitLumpSumUnitBreakdown\(item, getJobLineItemColumns\(\)\.preset\)/g) || []).length, 6);
  // the contractor's editor inputs (Qty / SF/Unit Price labels) are not conditional
  assert.ok(!/getPdfLineItemColumns\(\)[^\n]*<label/.test(page));
});

test('email: payload carries the estimate\'s setting; route applies it to text + HTML, optional lines keep price', () => {
  const page = src('app/page.tsx');
  assert.ok(/lineItemColumns: getJobLineItemColumns\(\),/.test(page));
  const route = src('app/api/documents/send/route.ts');
  assert.ok(route.includes("effectiveLineItemColumns(body.lineItemColumns, 'email')"));
  assert.ok(route.includes('lineItemDetailText(it, lineCols, money)'));
  assert.ok(route.includes('lineCols.total || keepTotal'));
  assert.ok(route.includes('rowHtmlFor(openOptionalItems, true)'));
  assert.ok(route.includes('formatLine(it, i, true)'));
  // totals math is not routed through the setting
  assert.ok(!/lineCols[^\n]*(grandTotal|taxAmount|subtotalBeforeDiscount)/.test(route));
});

test('client page API only sends unit / unit price when they are shown; totals untouched', () => {
  const route = src('app/api/client/document/route.ts');
  assert.ok(route.includes("resolveLineItemColumns(profile, settingsProfile, lineColsAccount)"));
  assert.ok(route.includes("'client'"));
  assert.ok(route.includes('...(lineCols.unit ?'));
  assert.ok(route.includes('...(lineCols.unitPrice ?'));
  assert.ok(/lineItemColumns: lineCols,/.test(route));
  assert.ok(/grandTotal: due\.grandTotal,/.test(route), 'grand total still computed as before');
});

test('client approve page: total column, detail line and optional-line price', () => {
  const page = src('app/client/approve/page.tsx');
  assert.ok(page.includes('{lineCols.total && <th className="text-right p-2">Total</th>}'));
  assert.ok(page.includes('lineItemDetailText(it, lineCols, money)'));
  assert.ok((page.match(/data-proof="item-detail"/g) || []).length >= 3);
  // optional picker keeps its price so the client can decide
  assert.ok(page.includes('{money(it.total)}'));
  // Totals / deposit / pay section still renders independent of the setting
  assert.ok(page.includes('doc?.showDiscountOnEstimate'));
});

test('Profile card is mounted and saves through saveProfileSettings (applies to open estimate)', () => {
  const page = src('app/page.tsx');
  assert.ok(page.includes('<LineItemColumnsSetting'));
  assert.ok(/lineItemColumns: next \};\s*setProfile\(nextProfile\);\s*await saveProfileSettings\(nextProfile\);/.test(page));
  // Profile shows COMPANY default (not the open estimate's copy) after loading an estimate
  assert.ok(page.includes('lineItemColumns: _jobLineCols'));
  assert.ok(page.includes('lineItemColumns: _latestLineCols'));
});

test('the card is easy to reach: Company Info (not a Settings tab), heading, jump link, and editor link', () => {
  const page = src('app/page.tsx');
  // Real tab labels — there is no Settings tab
  assert.ok(page.includes('>Company Info</button>') || /setProfileTab\('info'\)/.test(page));
  assert.ok(page.includes('Client Payments'));
  assert.ok(page.includes('Billing / Contact Us'));
  assert.ok(!/setProfileTab\('settings'\)/.test(page));
  // Owner-only Company Info tab still wraps the setting
  assert.ok(/!currentCrew && profileTab === 'info'/.test(page));
  // Grouped under a clear heading, next to deposit/tax/discount — not buried after receptionist
  const heading = page.indexOf('What clients see on estimates');
  const deposit = page.indexOf('Default Deposit on Approved Estimates');
  const taxes = page.indexOf('Enable Taxes on Estimates');
  const card = page.indexOf('<LineItemColumnsSetting');
  const ai = page.indexOf('When on, show AI Job Renderings on estimates');
  const receptionist = page.lastIndexOf('AI Receptionist on dashboard');
  assert.ok(heading > 0 && card > heading, 'card sits under the What clients see heading');
  assert.ok(deposit < heading && taxes < heading, 'section follows deposit and taxes');
  assert.ok(card < ai, 'section comes before AI Job Renderings');
  // The heading occurrence used above is in Company Info, not a later copy
  assert.ok(receptionist > card, 'AI Receptionist (still lower on the page) is after the card');
  assert.ok(page.includes('data-testid="what-clients-see-section"'));
  assert.ok(page.includes('data-testid="company-info-jump-links"'));
  assert.ok(page.includes('data-testid="jump-what-clients-see"'));
  assert.ok(page.includes("scrollProfileSectionInView('what-clients-see')"));
  // Estimate editor: one owner-only link next to Add Line Item
  assert.ok(page.includes('data-testid="open-line-item-columns-setting"'));
  assert.ok(page.includes("openCompanyProfileSection('line-item-columns')"));
  const addLine = page.indexOf("{t('addLineItem')}");
  const editorLink = page.indexOf('data-testid="open-line-item-columns-setting"');
  assert.ok(addLine > 0 && editorLink > addLine && editorLink - addLine < 800, 'link is next to Add Line Item');
});
