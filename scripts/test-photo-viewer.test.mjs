// Run: node --test scripts/test-photo-viewer.test.mjs
// Customer photo viewer: swipe / zoom math and the wiring on the approve page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const V = await jiti.import(path.join(root, 'lib/photo-viewer-math.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

test('counter: "2/5", empty for a single photo, index clamped', () => {
  assert.equal(V.viewerCounter(1, 5), '2/5');
  assert.equal(V.viewerCounter(0, 5), '1/5');
  assert.equal(V.viewerCounter(9, 5), '5/5');
  assert.equal(V.viewerCounter(0, 1), '');
  assert.equal(V.viewerCounter(0, 0), '');
});

test('next / previous stop at the ends (no wrap)', () => {
  assert.equal(V.stepIndex(0, -1, 5), 0);
  assert.equal(V.stepIndex(4, 1, 5), 4);
  assert.equal(V.stepIndex(2, 1, 5), 3);
  assert.equal(V.stepIndex(2, -1, 5), 1);
  assert.equal(V.stepIndex(0, 1, 0), 0);
  assert.equal(V.clampIndex(-3, 4), 0);
  assert.equal(V.clampIndex(99, 4), 3);
  assert.equal(V.clampIndex(NaN, 4), 0);
});

test('swipe: left = next, right = previous; short, vertical, or zoomed drags are ignored', () => {
  assert.equal(V.swipeDirection(-120, 10, 1), 1);
  assert.equal(V.swipeDirection(120, -10, 1), -1);
  assert.equal(V.swipeDirection(-30, 0, 1), 0, 'too short');
  assert.equal(V.swipeDirection(-80, 200, 1), 0, 'mostly vertical (scrolling gesture)');
  assert.equal(V.swipeDirection(-200, 0, 2.5), 0, 'zoomed in → pan, not change photo');
});

test('zoom is clamped to 1×–5×', () => {
  assert.equal(V.clampScale(0.2), 1);
  assert.equal(V.clampScale(9), 5);
  assert.equal(V.clampScale(2), 2);
  assert.equal(V.clampScale(NaN), 1);
});

test('double tap zooms in around the tap, and back out when already zoomed', () => {
  const z = V.toggleDoubleTapZoom(V.VIEWER_IDENTITY, { x: 100, y: 40 });
  assert.equal(z.scale, V.VIEWER_DOUBLE_TAP_SCALE);
  // The tapped point stays under the finger: p = t + (p0 - t)*... ⇒ x = 100 - 100*2.5
  assert.equal(z.x, 100 - 100 * V.VIEWER_DOUBLE_TAP_SCALE);
  assert.equal(z.y, 40 - 40 * V.VIEWER_DOUBLE_TAP_SCALE);
  assert.deepEqual(V.toggleDoubleTapZoom(z, { x: 0, y: 0 }), V.VIEWER_IDENTITY);
});

test('pinch keeps the midpoint fixed and never exceeds the limits', () => {
  const z = V.zoomAround({ scale: 1, x: 0, y: 0 }, 2, { x: 50, y: 0 });
  assert.deepEqual(z, { scale: 2, x: -50, y: 0 });
  assert.equal(V.zoomAround({ scale: 4, x: 0, y: 0 }, 40, { x: 0, y: 0 }).scale, 5);
});

test('panning is limited to the zoomed image edges; un-zoomed image cannot move', () => {
  const stage = { width: 390, height: 700 };
  const image = { width: 380, height: 285 };
  const t = V.clampPan({ scale: 2, x: 9999, y: -9999 }, stage, image);
  assert.equal(t.scale, 2);
  assert.equal(t.x, (380 * 2 - 390) / 2);
  assert.equal(t.y, 0, 'image shorter than the stage cannot be dragged vertically');
  assert.deepEqual(V.clampPan({ scale: 1, x: 50, y: 50 }, stage, image), { scale: 1, x: 0, y: 0 });
});

test('viewer has close button, arrows, counter, keyboard, pinch/double-tap, portal', () => {
  const c = src('components/PhotoViewer.tsx');
  assert.match(c, /aria-label="Close photo viewer"/);
  assert.match(c, /Close\s*<\/button>/);
  assert.match(c, /aria-label="Previous photo"/);
  assert.match(c, /aria-label="Next photo"/);
  assert.match(c, /data-testid="photo-viewer-counter"/);
  assert.match(c, /e\.key === 'ArrowLeft'/);
  assert.match(c, /e\.key === 'ArrowRight'/);
  assert.match(c, /e\.key === 'Escape'/);
  assert.match(c, /beginPinch/);
  assert.match(c, /toggleDoubleTapZoom/);
  assert.match(c, /touchAction: 'none'/);
  assert.match(c, /createPortal/, 'portal keeps clicks away from a surrounding <label>');
  assert.match(c, /onError=\{onImageError\}/, 'expired signed URL still triggers a refresh');
  assert.match(c, /referrerPolicy="no-referrer"/);
});

test('approve page: tap-to-enlarge hints, section-wide viewer lists, refresh kept', () => {
  const c = src('components/ClientJobMedia.tsx');
  assert.match(c, /Tap a photo to enlarge/);
  assert.match(c, /Tap a picture to enlarge it/);
  assert.match(c, /<PhotoViewer/);
  assert.match(c, /siteViewerPhotos/);
  assert.match(c, /renderingViewerPhotos/);
  assert.match(c, /handleError/);
  assert.match(c, /onExpired\?\.\(\)/);
  assert.match(c, /Concept rendering: an AI illustration/);
  assert.match(c, /Concept rendering — AI illustration, not a guarantee/);
  const page = src('app/client/approve/page.tsx');
  assert.match(page, /approve and pay at the bottom of this page/);
  assert.match(page, /✓ Approve estimate/);
});
