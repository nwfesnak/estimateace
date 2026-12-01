import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = process.cwd();

function loadTsModule(relPath) {
  const src = fs.readFileSync(path.join(root, relPath), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec.startsWith('@/')) return loadTsModule(spec.slice(2) + '.ts');
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const snap = loadTsModule('lib/job-settings-snapshot.ts');
const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');

// An estimate created when the default deposit was 10%.
const globalAtCreate = { depositPercentage: 10, showDepositOnApproval: true, taxesEnabled: true, chargeCCFee: false, ccFeePercentage: 3 };
const jobSnapshot = snap.buildNewJobSettingsSnapshot(globalAtCreate);

test('BEFORE the fix: an estimate keeps its 10% snapshot even though Settings now says 50%', () => {
  const savedRow = { profile: { ...jobSnapshot, _jobSettingsSnapshottedAt: '2026-11-01T00:00:00Z' } };
  const reopened = snap.resolveJobSettingsFromDoc(savedRow.profile, { ...globalAtCreate, depositPercentage: 50 });
  assert.equal(reopened.depositPercentage, 10);
});

test('changing deposit 10% -> 50% in Settings is detected as a change for the open estimate', () => {
  const changes = snap.diffGlobalSettingsForJob(globalAtCreate, { ...globalAtCreate, depositPercentage: 50 }, jobSnapshot);
  assert.deepEqual(changes, { depositPercentage: 50 });
});

test('AFTER the fix: applying the changes saves 50% on the estimate and it reopens at 50%', () => {
  const changes = snap.diffGlobalSettingsForJob(globalAtCreate, { ...globalAtCreate, depositPercentage: 50 }, jobSnapshot);
  const saved = snap.applyJobSettingsChanges(jobSnapshot, changes);
  assert.equal(saved.depositPercentage, 50);
  // other per-estimate settings are untouched
  assert.equal(saved.taxesEnabled, jobSnapshot.taxesEnabled);
  assert.deepEqual(saved.paymentSettings, jobSnapshot.paymentSettings);
  const reopened = snap.resolveJobSettingsFromDoc(
    { ...saved, _jobSettingsSnapshottedAt: '2026-11-01T00:00:00Z' },
    globalAtCreate // even with company default still at 10
  );
  assert.equal(reopened.depositPercentage, 50);
});

test('saving an old estimate without changing Settings never swaps in today\'s defaults', () => {
  // Estimate made at 10%; company default was later moved to 30% (a different day).
  const nowGlobal = { ...globalAtCreate, depositPercentage: 30 };
  const same = snap.diffGlobalSettingsForJob(nowGlobal, nowGlobal, jobSnapshot);
  assert.deepEqual(same, {});
  assert.equal(snap.applyJobSettingsChanges(jobSnapshot, same).depositPercentage, 10);
});

test('every Settings-only per-estimate option is carried: deposit toggle/min, escrow, card fee, tax, display, terms, payment methods', () => {
  const next = {
    ...globalAtCreate,
    depositPercentage: 40,
    showDepositOnApproval: false,
    depositMinimumAmount: 500,
    thirdPartyEscrowEnabled: true,
    escrowMinimumAmount: 5000,
    chargeCCFee: true,
    ccFeePercentage: 3.5,
    taxesEnabled: false,
    showDiscountOnEstimate: true,
    showClientEstimateDisplay: false,
    termsDisplayMode: 'printed',
    paymentSettings: { venmo: { enabled: true, connected: true, handle: '@pay' } },
  };
  const changes = snap.diffGlobalSettingsForJob(globalAtCreate, next, jobSnapshot);
  assert.deepEqual(Object.keys(changes).sort(), [...snap.JOB_SETTINGS_SYNC_KEYS].sort());
  const saved = snap.applyJobSettingsChanges(jobSnapshot, changes);
  assert.equal(saved.showDepositOnApproval, false);
  assert.equal(saved.depositMinimumAmount, 500);
  assert.equal(saved.thirdPartyEscrowEnabled, true);
  assert.equal(saved.escrowMinimumAmount, 5000);
  assert.equal(saved.chargeCCFee, true);
  assert.equal(saved.ccFeePercentage, 3.5);
  assert.equal(saved.taxesEnabled, false);
  assert.equal(saved.showDiscountOnEstimate, true);
  assert.equal(saved.showClientEstimateDisplay, false);
  assert.equal(saved.termsDisplayMode, 'printed');
  assert.equal(saved.paymentSettings.venmo.handle, '@pay');
});

test('per-job AI renderings toggle is never overwritten by Settings changes', () => {
  const job = { ...jobSnapshot, aiJobRenderingEnabled: false };
  const changes = snap.diffGlobalSettingsForJob(
    { ...globalAtCreate, aiJobRenderingEnabled: false },
    { ...globalAtCreate, aiJobRenderingEnabled: true },
    job
  );
  assert.equal('aiJobRenderingEnabled' in changes, false);
});

test('unknown previous global value is compared against the estimate itself', () => {
  const changes = snap.diffGlobalSettingsForJob({}, { depositPercentage: 50 }, jobSnapshot);
  assert.equal(changes.depositPercentage, 50);
});

test('page wiring: Save Estimate applies + saves pending settings; Settings save records them; reload clears them', () => {
  const save = page.slice(page.indexOf('const saveNamedEstimate = async'), page.indexOf('const printDocument'));
  assert.match(save, /pendingJobSettingsRef\.current/);
  assert.match(save, /applyJobSettingsChanges\(jobSettingsRef\.current/);
  assert.match(save, /saveToDB\(\s*settingsWithChanges \? \{ quiet: false, jobSettings: settingsWithChanges \}/);
  const prof = page.slice(page.indexOf('const saveProfileSettings = async'), page.indexOf('const saveEstimateBreakdownSettings'));
  assert.match(prof, /diffGlobalSettingsForJob\(\s*getProfileSettingsCache\(\)/);
  const load = page.slice(page.indexOf('const loadSelectedEstimate = async'), page.indexOf('const loadSelectedEstimate = async') + 800);
  assert.match(load, /pendingJobSettingsRef\.current = null/);
});

test('estimate preview deposit amount uses the estimate\'s own %, matching the "(N% of total)" label', () => {
  assert.doesNotMatch(page, /grandTotal \* \(profile\.depositPercentage/);
  assert.match(page, /const depositBase = grandTotal \* \(jobSettings\.depositPercentage \|\| 0\) \/ 100;/);
});

test('editor has a per-estimate deposit % field', () => {
  assert.match(page, /data-testid="estimate-deposit-setting"/);
  assert.match(page, /id="estimate-deposit-percent"/);
});
