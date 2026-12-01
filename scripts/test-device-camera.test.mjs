// Run: npm run test:device-camera — in-app camera (line-item "Take photo"): Done stays reachable,
// no orphaned camera stream after close, preview recovers when paused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const S = await jiti.import(path.join(root, 'lib/device-camera-session.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

function fakeStream() {
  const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  return { track, getTracks: () => [track] };
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('stream obtained AFTER the camera was closed is stopped immediately (no orphaned camera)', async () => {
  const d = deferred();
  const stream = fakeStream();
  let closed = false;
  const p = S.requestStreamWithFallback(() => d.promise, [{ video: true }], () => closed);
  closed = true; // user hit Done while the permission prompt / camera start was pending
  d.resolve(stream);
  const r = await p;
  assert.equal(r.cancelled, true);
  assert.equal(r.stream, null);
  assert.equal(stream.track.readyState, 'ended', 'late stream must be stopped, not left running');
});

test('open camera keeps its stream; failed constraints fall back to the next set', async () => {
  const stream = fakeStream();
  const seen = [];
  const gum = async (c) => { seen.push(c.n); if (c.n < 3) throw new Error('OverconstrainedError'); return stream; };
  const r = await S.requestStreamWithFallback(gum, [{ n: 1 }, { n: 2 }, { n: 3 }], () => false);
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(r.stream, stream);
  assert.equal(r.cancelled, false);
  assert.equal(stream.track.readyState, 'live');
});

test('permission denied on every attempt reports the last error (not cancelled)', async () => {
  const err = new Error('NotAllowedError');
  const r = await S.requestStreamWithFallback(async () => { throw err; }, [{}, {}], () => false);
  assert.equal(r.stream, null);
  assert.equal(r.cancelled, false);
  assert.equal(r.lastError, err);
});

test('cancel between fallback attempts stops further getUserMedia calls', async () => {
  let calls = 0; let closed = false;
  const gum = async () => { calls++; closed = true; throw new Error('fail'); };
  const r = await S.requestStreamWithFallback(gum, [{}, {}, {}], () => closed);
  assert.equal(calls, 1);
  assert.equal(r.cancelled, true);
});

test('stopMediaStream tolerates null and throwing tracks', () => {
  S.stopMediaStream(null);
  S.stopMediaStream({ getTracks: () => [{ stop() { throw new Error('x'); } }] });
});

test('computeShellBox: normal viewport → null (stylesheet unchanged)', () => {
  assert.equal(S.computeShellBox({ width: 390, height: 844, offsetTop: 0, offsetLeft: 0 }, 390, 844), null);
  assert.equal(S.computeShellBox(null, 390, 844), null);
  assert.equal(S.computeShellBox({ width: 0, height: 0, offsetTop: 0, offsetLeft: 0 }, 390, 844), null);
  assert.equal(S.computeShellBox({ width: 389.6, height: 843.4, offsetTop: 0.4, offsetLeft: 0 }, 390, 844), null, 'sub-pixel rounding ignored');
});

test('computeShellBox: iOS keyboard overlay shrinks the box above the keyboard', () => {
  const b = S.computeShellBox({ width: 390, height: 508, offsetTop: 0, offsetLeft: 0 }, 390, 844);
  assert.deepEqual({ ...b }, { top: 0, left: 0, width: 390, height: 508, reachesBottom: false });
});

test('computeShellBox: panned / pinch-zoomed visual viewport → box follows what is visible', () => {
  const b = S.computeShellBox({ width: 312, height: 675.2, offsetTop: 120, offsetLeft: 40, scale: 1.25 }, 390, 844);
  assert.equal(b.top, 120);
  assert.equal(b.left, 40);
  assert.equal(b.width, 312);
  assert.equal(b.height, 675.2);
  assert.equal(b.reachesBottom, false);
  const bottom = S.computeShellBox({ width: 312, height: 675.2, offsetTop: 168.8, offsetLeft: 0, scale: 1.25 }, 390, 844);
  assert.equal(bottom.reachesBottom, true);
});

test('DeviceCamera.tsx wiring: blur, scroll reset, visualViewport sync, footer Done, restart handling', () => {
  const cam = src('components/DeviceCamera.tsx');
  // 1. close the keyboard / drop focus when the camera opens (covers every open handler)
  assert.match(cam, /active\.blur\(\)/);
  // 3. reset scroll + follow the visual viewport, and remove every listener on close
  assert.match(cam, /window\.scrollTo\(0, 0\)/);
  assert.match(cam, /vvTarget\?\.addEventListener\('resize', scheduleSync\)/);
  assert.match(cam, /vvTarget\?\.addEventListener\('scroll', scheduleSync\)/);
  assert.match(cam, /vvTarget\?\.removeEventListener\('resize', scheduleSync\)/);
  assert.match(cam, /vvTarget\?\.removeEventListener\('scroll', scheduleSync\)/);
  assert.match(cam, /computeShellBox\(vv, window\.innerWidth, window\.innerHeight\)/);
  assert.match(cam, /maximum-scale=1/);
  assert.match(cam, /viewport-fit=cover/);
  assert.match(cam, /viewportMetaPrev\.current/); // restored on close
  // 4. second Done in the footer, same handler, accessible label
  assert.match(cam, /className="device-camera-footer-done"\s+onClick=\{handleDone\}/);
  assert.match(cam, /aria-label=\{captured > 0 \? `Done, close camera/);
  // 5. close during pending getUserMedia + restart on ended / visibility
  assert.match(cam, /requestStreamWithFallback\(/);
  assert.match(cam, /sessionRef\.current \+= 1/);
  assert.match(cam, /track\.addEventListener\('ended', onEnded\)/);
  assert.match(cam, /trackCleanupRef\.current = \(\) => track\.removeEventListener\('ended', onEnded\)/);
  assert.match(cam, /document\.addEventListener\('visibilitychange', onVisibility\)/);
  assert.match(cam, /document\.removeEventListener\('visibilitychange', onVisibility\)/);
  assert.match(cam, /restartRef\.current\?\.\(\)/);
  assert.match(cam, /MAX_AUTO_RESTARTS/);
  // Header Done is still there
  assert.match(cam, /className="device-camera-done" onClick=\{handleDone\}/);
});

test('footer Done is styled and the shell is still safe-area aware', () => {
  const css = src('app/globals.css');
  assert.match(css, /\.device-camera-footer-done\s*\{/);
  assert.match(css, /\.device-camera-shell\s*\{[^}]*padding-bottom: env\(safe-area-inset-bottom\)/s);
  assert.match(css, /\.device-camera-shell\s*\{[^}]*height: 100dvh/s);
});

test('line-item description textarea is 16px on touch/mobile (no iOS auto-zoom), 14px on desktop', () => {
  const page = src('app/page.tsx');
  assert.match(page, /className="min-h-\[72px\] text-base md:text-sm leading-relaxed border-0 shadow-none focus-visible:ring-0 px-1 py-1"/);
  assert.doesNotMatch(page, /min-h-\[72px\] text-sm leading-relaxed/);
});
