import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = process.cwd();
const cache = new Map();
function loadTsModule(relPath) {
  if (cache.has(relPath)) return cache.get(relPath);
  const src = fs.readFileSync(path.join(root, relPath), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  cache.set(relPath, mod.exports);
  const req = (spec) => {
    if (spec.startsWith('@/')) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        const rel = spec.slice(2) + ext;
        if (fs.existsSync(path.join(root, rel))) return loadTsModule(rel);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(req, mod, mod.exports);
  return mod.exports;
}

const { keepStoredFeeSetting, applyLiveFeeSetting } = loadTsModule('lib/company-fee-setting.ts');
const { resolveJobSettingsFromDoc, buildNewJobSettingsSnapshot } = loadTsModule('lib/job-settings-snapshot.ts');
const { computeProcessingFee } = loadTsModule('lib/stripe-fees.ts');
const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
const checkoutRoute = fs.readFileSync(path.join(root, 'app/api/client/checkout/route.ts'), 'utf8');

// Mirrors upsertUserSettingsProfile in app/page.tsx: the saved profile is
// { ...existing, ...getSafeProfileSnapshot(next) } and the snapshot ALWAYS carries
// chargeCCFee: full.chargeCCFee === true (so a stale profile means "false").
function snapshotOf(full) {
  return {
    company: full.company || '',
    aiPriceMemory: full.aiPriceMemory || {},
    chargeCCFee: full.chargeCCFee === true,
    ccFeePercentage: Number.isFinite(Number(full.ccFeePercentage)) ? Math.max(0, Number(full.ccFeePercentage)) : 3,
  };
}
function makeStore(initial = {}) {
  const store = { row: { ...initial } };
  store.save = (next, options, { guard }) => {
    const live = guard ? applyLiveFeeSetting(next, store.liveProfile ?? next, options) : next;
    const merged = { ...store.row, ...snapshotOf(live) };
    store.row = guard ? keepStoredFeeSetting(merged, store.row, options) : merged;
  };
  return store;
}

test('BEFORE the fix: a stale profile save (other device / debounced AI-price save) turns the fee back off', () => {
  const db = makeStore({ company: 'Acme', chargeCCFee: false });
  db.save({ company: 'Acme', chargeCCFee: true }, { writeFee: true }, { guard: false }); // owner flips it on
  assert.equal(db.row.chargeCCFee, true);
  db.save({ company: 'Acme', chargeCCFee: false, aiPriceMemory: { drywall: 1 } }, undefined, { guard: false }); // stale copy
  assert.equal(db.row.chargeCCFee, false, 'old code wrote the stale false back');
});

test('AFTER the fix: save, then a stale non-fee save, then reload keeps the fee ON', () => {
  const db = makeStore({ company: 'Acme', chargeCCFee: false });
  db.save({ company: 'Acme', chargeCCFee: true, ccFeePercentage: 3.5 }, { writeFee: true }, { guard: true });
  // another device (its own in-memory copy is stale too): only the stored value can protect it
  db.liveProfile = { chargeCCFee: false, ccFeePercentage: 3 };
  db.save({ company: 'Acme', chargeCCFee: false, ccFeePercentage: 3, aiPriceMemory: { drywall: 1 } }, undefined, { guard: true });
  // same device, stale captured copy (debounced save): the live in-memory switch is used
  db.liveProfile = { chargeCCFee: true, ccFeePercentage: 3.5 };
  db.save({ company: 'Acme (renamed)', aiPriceMemory: { drywall: 1 } }, { quiet: true }, { guard: true }); // blank default for the fee fields
  assert.equal(db.row.chargeCCFee, true);
  assert.equal(db.row.ccFeePercentage, 3.5);
  assert.equal(db.row.aiPriceMemory.drywall, 1, 'the non-fee change still saves');
  const reloaded = resolveJobSettingsFromDoc({}, db.row);
  assert.equal(reloaded.chargeCCFee, true);
  assert.equal(reloaded.ccFeePercentage, 3.5);
});

test('the fee controls can still turn the fee off and change the rate', () => {
  const db = makeStore({ chargeCCFee: true, ccFeePercentage: 3 });
  db.save({ chargeCCFee: false, ccFeePercentage: 3 }, { writeFee: true }, { guard: true });
  assert.equal(db.row.chargeCCFee, false);
  db.save({ chargeCCFee: false, ccFeePercentage: 4.2 }, { writeFee: true }, { guard: true });
  assert.equal(db.row.ccFeePercentage, 4.2);
});

test('first save with nothing stored yet writes the caller value (no fee key to preserve)', () => {
  const out = keepStoredFeeSetting({ chargeCCFee: false, ccFeePercentage: 3 }, null);
  assert.equal(out.chargeCCFee, false);
  const live = applyLiveFeeSetting({ chargeCCFee: false }, { chargeCCFee: true, ccFeePercentage: 5 });
  assert.equal(live.chargeCCFee, true);
  assert.equal(live.ccFeePercentage, 5);
});

test('defaults never overwrite a saved ON value when settings load or a new job is built', () => {
  const saved = { chargeCCFee: true, ccFeePercentage: 3.5 };
  assert.equal(buildNewJobSettingsSnapshot(saved).chargeCCFee, true);
  // an older job copy that has no fee flag falls back to the company setting
  assert.equal(resolveJobSettingsFromDoc({ depositPercentage: 10 }, saved).chargeCCFee, true);
  assert.equal(resolveJobSettingsFromDoc({}, saved).ccFeePercentage, 3.5);
});

test('page.tsx: only the fee switch, the fee rate and Save Profile pass writeFee; the writer is guarded', () => {
  assert.equal((page.match(/writeFee: true/g) || []).length, 3);
  assert.match(page, /profile: keepStoredFeeSetting\(profileWithMileage, existing, feeOptions\)/);
  assert.match(page, /await upsertUserSettingsProfile\(nextProfile, options\)/);
  assert.match(page, /applyLiveFeeSetting\(nextProfileArg, profileRef\.current, options\)/);
  const toggle = page.slice(page.indexOf('checked={!!profile.chargeCCFee}'));
  assert.match(toggle.slice(0, 900), /saveProfileSettings\(nextProfile, \{ quiet: true, writeFee: true \}\)/);
});

test('checkout adds the card fee when the company setting is ON and not when it is OFF', () => {
  const on = computeProcessingFee(1000, { method: 'stripe', chargeFees: true, percentRate: 3 });
  assert.ok(on.feeAmount > 0, 'fee added when ON');
  const off = computeProcessingFee(1000, { method: 'stripe', chargeFees: false, percentRate: 3 });
  assert.equal(off.feeAmount, 0);
  // an older job without its own fee flag follows the company setting that checkout reads
  const resolved = resolveJobSettingsFromDoc({ depositPercentage: 20 }, { chargeCCFee: true, ccFeePercentage: 3 });
  assert.equal(resolved.chargeCCFee, true);
  assert.match(checkoutRoute, /resolveJobSettingsFromDoc\(profile, sp\)/);
  assert.match(checkoutRoute, /chargeCCFee: snap\.chargeCCFee/);
  assert.match(checkoutRoute, /passProcessingFee: wantBank \? false : chargeFees/);
  assert.match(checkoutRoute, /feePercentRate: wantBank \? 0 : feePercentRate/);
});
