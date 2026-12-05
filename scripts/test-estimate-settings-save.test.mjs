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
    lineItemColumns: { preset: 'price_only' },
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
  assert.equal(saved.lineItemColumns.preset, 'price_only');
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
  const save = page.slice(page.indexOf('const applyPendingJobSettings = '), page.indexOf('const printDocument'));
  assert.match(save, /pendingJobSettingsRef\.current/);
  assert.match(save, /applyJobSettingsChanges\(jobSettingsRef\.current/);
  assert.match(save, /const settingsWithChanges = applyPendingJobSettings\(\)/);
  assert.match(save, /saveToDB\(\s*settingsWithChanges \? \{ quiet: false, jobSettings: settingsWithChanges \}/);
  const prof = page.slice(page.indexOf('const saveProfileSettings = async'), page.indexOf('const saveEstimateBreakdownSettings'));
  assert.match(prof, /diffGlobalSettingsForJob\(\s*getProfileSettingsCache\(\)/);
  const load = page.slice(page.indexOf('const loadSelectedEstimate = async'), page.indexOf('const loadSelectedEstimate = async') + 800);
  assert.match(load, /pendingJobSettingsRef\.current = null/);
});

test('estimate preview deposit amount uses the estimate\'s own %, matching the "(N% of total)" label', () => {
  assert.doesNotMatch(page, /grandTotal \* \(profile\.depositPercentage/);
  // Send preview / editor deposit line uses contractorDepositPreview with the job snapshot %.
  assert.match(page, /contractorDepositPreview\(\{/);
  assert.match(page, /depositPercent: Number\(jobSettings\.depositPercentage\) \|\| 0,/);
  assert.match(page, /\(\{preview\.depositPercent \|\| 0\}% of total\)/);
});

test('editor has a per-estimate deposit % field', () => {
  assert.match(page, /data-testid="estimate-deposit-setting"/);
  assert.match(page, /id="estimate-deposit-percent"/);
});

// ── Save Profile applies to the open estimate (follow-up) ───────────────────────────────
test('Save Profile: profile at 50% vs estimate at 10% -> only the differing settings are applied', () => {
  const changes = snap.profileSettingsDifferingFromJob({ ...globalAtCreate, depositPercentage: 50 }, jobSnapshot);
  assert.deepEqual(changes, { depositPercentage: 50 });
  const saved = snap.applyJobSettingsChanges(jobSnapshot, changes);
  assert.equal(saved.depositPercentage, 50);
  assert.equal(saved.taxesEnabled, jobSnapshot.taxesEnabled);
});

test('Save Profile: works even if the 50% was typed earlier (no in-session diff needed)', () => {
  // Settings already saved at 50 before; clicking Save Profile again produces no "diff" vs cache,
  // but the open estimate (10) must still be brought in line.
  assert.deepEqual(snap.diffGlobalSettingsForJob({ ...globalAtCreate, depositPercentage: 50 }, { ...globalAtCreate, depositPercentage: 50 }, jobSnapshot), {});
  const changes = snap.profileSettingsDifferingFromJob({ ...globalAtCreate, depositPercentage: 50 }, jobSnapshot);
  assert.equal(changes.depositPercentage, 50);
});

test('Save Profile: nothing to do when the estimate already matches', () => {
  assert.deepEqual(snap.profileSettingsDifferingFromJob(globalAtCreate, jobSnapshot), {});
});

test('Save Profile: never touches the per-job AI renderings toggle or other estimates', () => {
  const job = { ...jobSnapshot, aiJobRenderingEnabled: false };
  const changes = snap.profileSettingsDifferingFromJob({ ...globalAtCreate, aiJobRenderingEnabled: true }, job);
  assert.equal('aiJobRenderingEnabled' in changes, false);
  // a second, different saved estimate is only changed if the caller applies changes to it
  const other = snap.buildNewJobSettingsSnapshot({ ...globalAtCreate, depositPercentage: 25 });
  assert.equal(other.depositPercentage, 25);
});

test('page wiring: saveProfile applies profile settings to the open estimate and says so; other estimates untouched', () => {
  const fn = page.slice(page.indexOf('const applyProfileSettingsToOpenEstimate'), page.indexOf('const companyProfileFingerprint'));
  assert.match(fn, /profileSettingsDifferingFromJob\(nextProfile, jobSettingsRef\.current\)/);
  assert.match(fn, /saveToDB\(\{ quiet: true, jobSettings: merged \}\)/);
  assert.match(fn, /documentType === 'invoice'/);
  assert.match(fn, /freshDocumentRef\.current/);
  assert.match(fn, /await applyProfileSettingsToOpenEstimate\(profile\)/);
  assert.match(fn, /Your other saved estimates were not changed/);
});

test('page wiring: loading an estimate does not replace the company deposit default with the estimate\'s own copy', () => {
  const load = page.slice(page.indexOf('const loadSelectedEstimate = async'), page.indexOf('const loadSelectedEstimate = async') + 12000);
  assert.match(load, /depositPercentage:\s*cached\.depositPercentage \?\?/);
  assert.doesNotMatch(load, /depositPercentage: loadedProfile\.depositPercentage \?\?/);
  assert.match(load, /pendingJobSettingsRef\.current\?\.docId !== loadedDocNumberRef\.current/);
});
