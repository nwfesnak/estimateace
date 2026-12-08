// Run: npm run test:photo-estimate — LiDAR hardening: scan-only estimates, measured quantities,
// JS scan timeout/cancel handling, and static checks on the Swift plugin (settled guard, 20 s timeout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const P = await jiti.import(path.join(root, 'lib/photo-estimate.ts'));
const R = await jiti.import(path.join(root, 'lib/room-scan.ts'));
const A = await jiti.import(path.join(root, 'lib/ai-allowance.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const tiny = 'data:image/jpeg;base64,' + 'A'.repeat(100);
const SCAN = { floorSqft: 180, wallSqft: 420, perimeterLf: 54, ceilingFt: 8, doors: 2, windows: 3, source: 'lidar' };

// ---------- scan-only validation (server + client) ----------

test('server validation: photos and/or measurements; neither is rejected', () => {
  assert.deepEqual(P.validateEstimateInput([], SCAN), { photos: [] });
  assert.deepEqual(P.validateEstimateInput(undefined, { floorSqft: 100, source: 'manual' }), { photos: [] });
  assert.deepEqual(P.validateEstimateInput([tiny], null), { photos: [tiny] });
  assert.deepEqual(P.validateEstimateInput([tiny], SCAN), { photos: [tiny] });
  for (const bad of [[], undefined, null, 'x']) {
    const r = P.validateEstimateInput(bad, null);
    assert.equal(r.status, 400);
    assert.match(r.error, /photo or scan the room/);
  }
  // Measurements the sanitizer drops (negative / absurd) are not enough.
  assert.equal(P.validateEstimateInput([], P.sanitizeMeasurements({ floorSqft: -5, ceilingFt: 999 })).status, 400);
  // Only doors / windows / ceiling height is not enough to build an estimate.
  assert.equal(P.validateEstimateInput([], P.sanitizeMeasurements({ doors: 2, windows: 1, ceilingFt: 8 })).status, 400);
  // Photos are still fully validated when present.
  assert.equal(P.validateEstimateInput(['not-a-photo'], SCAN).status, 400);
  assert.equal(P.validateEstimateInput([tiny, tiny, tiny, tiny, tiny, tiny], SCAN).status, 400);
  // The old photo-only validator is unchanged.
  assert.equal(P.validatePhotos([]).status, 400);
});

test('client: Build estimate is enabled by photos or usable measurements (scan or typed)', () => {
  assert.equal(P.hasUsableMeasurements(null), false);
  assert.equal(P.hasUsableMeasurements({}), false);
  assert.equal(P.hasUsableMeasurements({ doors: 2, windows: 1, ceilingFt: 8 }), false);
  assert.equal(P.hasUsableMeasurements(R.scanToMeasurements({ floorSqft: 180, wallSqft: 400, perimeterLf: 54 })), true);
  assert.equal(P.hasUsableMeasurements(R.manualMeasurements({ lengthFt: 12, widthFt: 15 })), true);
  assert.equal(P.hasUsableMeasurements(R.scanToMeasurements({ floorSqft: 0, wallSqft: 0, perimeterLf: 0 })), false);
  const m = src('components/PhotoEstimateModal.tsx');
  assert.match(m, /const canBuild = photos\.length > 0 \|\| hasUsableMeasurements\(measure\)/);
  assert.match(m, /if \(!canBuild \|\| busy\) return;/);
  assert.match(m, /disabled=\{!canBuild \|\| busy \|\| adding\}/);
  assert.doesNotMatch(m, /disabled=\{!photos\.length/);
  assert.match(m, /Build estimate from room measurements/);
  assert.match(m, /measurements: measure,/);
});

test('route: scan-only goes to the AI as text, same model and schema; quota and credits still apply', () => {
  const r = src('app/api/photo-estimate/route.ts');
  assert.match(r, /\.\.\.photos\.map\(\(url\) => \(\{ type: 'image_url'/); // zero photos -> only the text part
  assert.match(r, /\{ type: 'text', text: prompt \}/);
  assert.match(r, /response_format: \{ type: 'json_object' \}/);
  assert.match(r, /const model = getXaiVisionModel\(\)/);
  assert.match(r, /photoCount: photos\.length/);
  assert.match(r, /measurements,\n\s*\}\);/); // measurements reach buildPhotoEstimate
  assert.match(r, /creditCost\('photo_estimate', \{ photos: photos\.length \}\)/);
  // Credits: scan-only costs the same as a one-photo estimate (the cost is clamped to 1-5 photos).
  assert.equal(A.creditCost('photo_estimate', { photos: 0 }), A.creditCost('photo_estimate', { photos: 1 }));
  assert.equal(A.creditCost('photo_estimate', { photos: 0 }), 9);
  assert.equal(A.creditCost('photo_estimate', { photos: 5 }), 13);
});

// ---------- prompt ----------

test('prompt: measurements add the quantity rules; no photos switches to a text-only prompt', () => {
  const withScan = P.buildPhotoEstimatePrompt({ tradeLabel: 'painting', photoCount: 2, measurements: SCAN });
  assert.match(withScan, /MEASURED ON SITE \(LiDAR room scan/);
  assert.match(withScan, /Floor or ceiling AREA lines[^\n]*qty 180, unit SF/);
  assert.match(withScan, /WALL area lines[^\n]*qty 420, unit SF/);
  assert.match(withScan, /Linear PERIMETER lines[^\n]*qty 54, unit LF/);
  assert.match(withScan, /Lines priced per door: qty 2, unit EA/);
  assert.match(withScan, /Lines priced per window: qty 3, unit EA/);
  assert.match(withScan, /Scale the materials and labor hours/);
  assert.match(withScan, /Look at the 2 job-site photo/);
  assert.doesNotMatch(withScan, /NO photos/);

  const partial = P.buildPhotoEstimatePrompt({ tradeLabel: 'painting', photoCount: 1, measurements: { wallSqft: 300, source: 'manual' } });
  assert.match(partial, /WALL area lines[^\n]*qty 300/);
  assert.doesNotMatch(partial, /Floor or ceiling AREA lines/);
  assert.doesNotMatch(partial, /per door/);
  assert.doesNotMatch(partial, /LiDAR room scan/);

  const scanOnly = P.buildPhotoEstimatePrompt({ tradeLabel: 'painting', photoCount: 0, measurements: SCAN, note: 'repaint' });
  assert.match(scanOnly, /There are NO photos/);
  assert.doesNotMatch(scanOnly, /Look at the 0 job-site/);
  assert.match(scanOnly, /CONTRACTOR NOTE: repaint/);
  assert.match(scanOnly, /Return ONLY JSON:/); // same output schema

  const none = P.buildPhotoEstimatePrompt({ tradeLabel: 'painting', photoCount: 1 });
  assert.doesNotMatch(none, /Measured quantities/);
});

// ---------- deterministic quantity post-processing ----------

test('categories: only clear whole-room area / perimeter lines match', () => {
  const c = P.measuredCategoryForLine;
  assert.equal(c('Prep and paint walls, 2 coats', 'sf'), 'wall');
  assert.equal(c('Hang and finish drywall', 'SF'), 'wall');
  assert.equal(c('Paint ceiling', 'SF'), 'floor');
  assert.equal(c('Install luxury vinyl plank flooring', 'sq ft'), 'floor');
  assert.equal(c('Replace baseboard', 'LF'), 'perimeter');
  assert.equal(c('Install crown molding', 'ln ft'), 'perimeter');
  // ambiguous or partial: left alone
  assert.equal(c('Paint walls and ceiling', 'SF'), null);
  assert.equal(c('Paint interior', 'SF'), null);
  assert.equal(c('Patch and repair drywall', 'SF'), null);
  assert.equal(c('Touch-up paint on walls', 'SF'), null);
  assert.equal(c('Paint accent wall', 'SF'), null);
  assert.equal(c('Replace exterior siding', 'SF'), null);
  assert.equal(c('Paint door trim', 'LF'), null);
  assert.equal(c('Window casing', 'LF'), null);
  assert.equal(c('Floor and wall tile', 'SF'), null);
  // wrong unit for the category
  assert.equal(c('Paint walls', 'EA'), null);
  assert.equal(c('Paint walls', 'LS'), null);
  assert.equal(c('Replace baseboard', 'SF'), null);
  assert.equal(c('Paint walls', 'LF'), null);
  assert.equal(c('Paint doors', 'EA'), null);
});

const aiLine = (description, qty, unit, hours = 10, mats = [{ description: 'Material', qty: 4, unit: 'gal', unitCost: 40 }]) => ({
  description, qty, unit, laborHours: hours, materials: mats,
});

test('post-processing sets qty to the measured value and scales materials and hours', () => {
  const { line, changed } = P.applyMeasuredQuantity(aiLine('Prep and paint walls', 400, 'SF'), SCAN);
  assert.equal(changed, true);
  assert.equal(line.qty, 420);
  assert.equal(line.laborHours, 10.5);
  assert.equal(line.materials[0].qty, 4.2);
  assert.equal(line.materials[0].unitCost, 40);

  assert.equal(P.applyMeasuredQuantity(aiLine('Replace baseboard', 60, 'LF'), SCAN).line.qty, 54);
  assert.equal(P.applyMeasuredQuantity(aiLine('Paint ceiling', 150, 'sf'), SCAN).line.qty, 180);
});

test('post-processing stays conservative', () => {
  const same = (l, m = SCAN) => {
    const out = P.applyMeasuredQuantity(l, m);
    assert.equal(out.changed, false);
    assert.equal(out.line, l);
  };
  same(aiLine('Prep and paint walls', 400, 'SF'), null);                 // no measurements
  same(aiLine('Prep and paint walls', 400, 'SF'), { floorSqft: 180 });   // no wall figure
  same(aiLine('Prep and paint walls', 420, 'SF'));                       // already equal
  same(aiLine('Patch drywall', 20, 'SF'));                               // partial
  same(aiLine('Paint walls and ceiling', 600, 'SF'));                    // ambiguous
  same(aiLine('Paint walls', 20, 'SF'));                                 // AI qty >5x off: sub-area, keep
  same(aiLine('Paint walls', 5000, 'SF'));                               // AI qty >5x off the other way
  same(aiLine('Paint doors', 3, 'EA'));                                  // per-opening lines are the AI's job
  same(aiLine('Paint walls', 0, 'SF'));                                  // no usable AI qty
  same('not an object');
});

test('buildPhotoEstimate: measured qty flows into price and an assumption says so', () => {
  const ai = {
    scopeSummary: 'Repaint room', trade: 'painting', confidence: 'high',
    lines: [
      aiLine('Prep and paint walls, 2 coats', 400, 'sf', 10, [{ description: 'Paint', qty: 4, unit: 'gal', unitCost: 40 }]),
      aiLine('Replace baseboard', 60, 'LF', 4, [{ description: 'Baseboard', qty: 60, unit: 'lf', unitCost: 1.5 }]),
      aiLine('Patch nail holes', 10, 'SF', 1, []),
    ],
    upsells: [aiLine('Paint ceiling', 150, 'SF', 3, [{ description: 'Ceiling paint', qty: 2, unit: 'gal', unitCost: 35 }])],
    assumptions: ['Walls need two coats'],
    questions: [],
  };
  const base = P.buildPhotoEstimate(ai, { tradeId: 'painting' });
  const est = P.buildPhotoEstimate(ai, { tradeId: 'painting', measurements: SCAN });
  assert.equal(est.lines[0].qty, 420);
  assert.equal(est.lines[1].qty, 54);
  assert.equal(est.lines[2].qty, 10); // patch untouched
  assert.equal(est.upsells[0].qty, 180);
  // line total follows the measured quantity (420/400 of the AI's own materials + labor)
  assert.ok(Math.abs(est.lines[0].total - base.lines[0].total * 1.05) < 0.1);
  assert.ok(est.lines[1].total < base.lines[1].total); // 54 / 60
  assert.equal(est.lines[2].total, base.lines[2].total);
  // materials + labor still equal the line total
  for (const l of [...est.lines, ...est.upsells]) {
    const parts = l.materialsList.reduce((s, m) => s + m.total, 0) + (l.laborBreakdown?.total || 0);
    assert.ok(Math.abs(parts - l.total) < 0.011);
  }
  assert.match(est.assumptions[0], /Quantities on 3 lines use your LiDAR scan/);
  assert.equal(est.assumptions[1], 'Walls need two coats');
  const typed = P.buildPhotoEstimate(ai, { tradeId: 'painting', measurements: { ...SCAN, source: 'manual' } });
  assert.match(typed.assumptions[0], /use your room measurements/);
  assert.deepEqual(base.assumptions, ['Walls need two coats']); // no measurements: unchanged
  assert.equal(base.lines[0].qty, 400);
});

// ---------- JS scan timeout / cancel (mocked plugin) ----------

const result = { floorSqft: 180, wallSqft: 420, grossWallSqft: 470, perimeterLf: 54, ceilingFt: 8, walls: [], doors: 1, windows: 2, openings: 0, openingSqft: 50, floorAreaSource: 'floor' };
const never = () => new Promise(() => {});

test('scan: success passes the native result through', async () => {
  const got = await R.scanRoomWith({ isSupported: async () => ({ supported: true }), scanRoom: async () => result }, { timeoutMs: 1000 });
  assert.equal(got.floorSqft, 180);
});

test('scan: canceled keeps its code and the UI says nothing', async () => {
  const cancel = Object.assign(new Error('Scan canceled.'), { code: 'CANCELED' });
  await assert.rejects(R.scanRoomWith({ isSupported: async () => ({ supported: true }), scanRoom: async () => { throw cancel; } }), (e) => e.code === 'CANCELED');
  assert.deepEqual(R.describeScanFailure(cancel), { kind: 'canceled', message: '' });
});

test('scan: a hung plugin times out with TIMEOUT, asks the scanner to close, and ignores a late result', async () => {
  let cancelled = 0;
  let resolveLate;
  const plugin = {
    isSupported: async () => ({ supported: true }),
    scanRoom: () => new Promise((r) => { resolveLate = r; }),
    cancelScan: async () => { cancelled += 1; },
  };
  const started = Date.now();
  const p = R.scanRoomWith(plugin, { timeoutMs: 40 });
  await assert.rejects(p, (e) => e.code === 'TIMEOUT' && /took too long/.test(e.message));
  assert.ok(Date.now() - started >= 35);
  assert.equal(cancelled, 1);
  resolveLate(result); // late native result: no unhandled error, no second settle
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(R.describeScanFailure({ code: 'TIMEOUT' }).kind, 'timeout');
  assert.match(R.describeScanFailure({ code: 'TIMEOUT' }).message, /took too long/);
});

test('scan: timeout works on older builds (no cancelScan, or cancelScan throws / rejects)', async () => {
  await assert.rejects(R.scanRoomWith({ isSupported: async () => ({ supported: true }), scanRoom: never }, { timeoutMs: 20 }), (e) => e.code === 'TIMEOUT');
  await assert.rejects(R.scanRoomWith({ scanRoom: never, cancelScan: () => { throw new Error('UNIMPLEMENTED'); } }, { timeoutMs: 20 }), (e) => e.code === 'TIMEOUT');
  await assert.rejects(R.scanRoomWith({ scanRoom: never, cancelScan: async () => { throw new Error('UNIMPLEMENTED'); } }, { timeoutMs: 20 }), (e) => e.code === 'TIMEOUT');
});

test('scan: native errors keep code and message; a throwing plugin is an error, not a hang', async () => {
  const native = Object.assign(new Error('No walls were found. Try again and point the phone at each wall.'), { code: 'SCAN_FAILED' });
  await assert.rejects(R.scanRoomWith({ scanRoom: async () => { throw native; } }), (e) => e.code === 'SCAN_FAILED' && /No walls/.test(e.message));
  await assert.rejects(R.scanRoomWith({ scanRoom: () => { throw new Error('boom'); } }), (e) => /boom/.test(e.message));
  assert.deepEqual(R.describeScanFailure(native), { kind: 'error', message: native.message });
  assert.equal(R.describeScanFailure({}).kind, 'error');
  assert.match(R.describeScanFailure(undefined).message, /Room scan failed/);
  const t = Object.assign(new Error('The room scan took too long to finish. Try again, or type the measurements.'), { code: 'TIMEOUT' });
  assert.equal(R.describeScanFailure(t).kind, 'timeout');
});

test('modal: measurements change only on a successful scan; cancel stays silent; timeout / error show a message', () => {
  const m = src('components/PhotoEstimateModal.tsx');
  const run = m.slice(m.indexOf('const runScan = async'), m.indexOf('const useManual'));
  assert.equal((run.match(/setMeasure\(/g) || []).length, 1, 'only one setMeasure, on success');
  assert.ok(run.indexOf('setMeasure(m)') > run.indexOf('hasUsableMeasurements(m)'));
  assert.match(run, /describeScanFailure\(e\)/);
  assert.match(run, /if \(failure\.kind !== 'canceled'\) setError\(failure\.message\)/);
  assert.match(run, /finally \{\s*setScanning\(false\);/);
  assert.match(src('lib/room-scan.ts'), /scanRoomWith\(RoomScan, opts\)/);
  assert.match(src('lib/room-scan.ts'), /ROOM_SCAN_MAX_MS = 10 \* 60_000/);
});

// ---------- Swift (static source checks; there is no compiler on CI) ----------

test('Swift: single main-thread settled guard, 20 s finish timeout, TIMEOUT code, cancel race', () => {
  const sw = src('ios/App/App/RoomScanPlugin.swift');
  // one settled flag, checked once in settle()
  assert.equal((sw.match(/private var settled = false/g) || []).length, 1);
  assert.doesNotMatch(sw, /\bfinished\b/);
  const settle = sw.slice(sw.indexOf('private func settle('), sw.indexOf('private func settleOnMain'));
  assert.match(settle, /dispatchPrecondition\(condition: \.onQueue\(\.main\)\)/);
  assert.match(settle, /guard !settled else \{ return \}\s*settled = true/);
  assert.match(settle, /timeoutWork\?\.cancel\(\)/);
  assert.match(settle, /onFinish = nil/);
  assert.match(settle, /dismiss\(animated: true\)/);
  // every path goes through settle: cancel, timeout, results, errors
  assert.match(sw, /func cancelFromHost\(\)[\s\S]*settle\(\.canceled\)/);
  assert.match(sw, /DispatchWorkItem \{ \[weak self\] in self\?\.settle\(\.timeout\) \}/);
  assert.match(sw, /static let finishTimeoutSeconds: TimeInterval = 20/);
  assert.match(sw, /asyncAfter\(deadline: \.now\(\) \+ RoomScanViewController\.finishTimeoutSeconds/);
  assert.match(sw, /call\.reject\("[^"]*", "TIMEOUT"\)/);
  assert.match(sw, /case timeout/);
  // delegate callbacks (maybe off-main) settle on main; a result after cancel is dropped
  const didPresent = sw.slice(sw.indexOf('func captureView(didPresent'), sw.indexOf('// MARK: RoomCaptureSessionDelegate'));
  assert.match(didPresent, /settleOnMain\(\.success\(processedResult\)\)/);
  assert.doesNotMatch(didPresent, /settle\(\.success/);
  assert.match(sw, /return !isSettledOnMain\(\)/);
  assert.match(sw, /private func settleOnMain\(_ outcome: RoomScanOutcome\) \{\s*DispatchQueue\.main\.async/);
  // busy state resets in onFinish, which settle() runs exactly once
  const onFinish = sw.slice(sw.indexOf('scanner.onFinish ='), sw.indexOf('presenter.present'));
  assert.match(onFinish, /self\?\.scanInProgress = false/);
  assert.match(onFinish, /case \.timeout:/);
  // cancelScan is exposed to JS
  assert.match(sw, /CAPPluginMethod\(name: "cancelScan", returnType: CAPPluginReturnPromise\)/);
  assert.match(sw, /@objc func cancelScan\(_ call: CAPPluginCall\)/);
  assert.match(sw, /Rejects with code "UNSUPPORTED", "CANCELED", "TIMEOUT"/);
  // the original wiring is intact
  assert.match(src('ios/App/App/EstimateAceBridgeViewController.swift'), /registerPluginInstance\(RoomScanPlugin\(\)\)/);
});
