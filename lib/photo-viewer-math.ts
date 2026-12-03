/**
 * Pure helpers for the customer photo viewer (components/PhotoViewer.tsx):
 * zoom limits, pan limits, swipe detection, and neighbour indexes. No DOM access, so they
 * are unit tested directly (scripts/test-photo-viewer.test.mjs).
 */

export const VIEWER_MIN_SCALE = 1;
export const VIEWER_MAX_SCALE = 5;
export const VIEWER_DOUBLE_TAP_SCALE = 2.5;
/** Horizontal travel (px) that counts as a swipe to the next / previous photo. */
export const VIEWER_SWIPE_PX = 50;
/** Two taps closer than this (ms) and 30px are a double tap. */
export const VIEWER_DOUBLE_TAP_MS = 300;

export type ViewerTransform = { scale: number; x: number; y: number };

export const VIEWER_IDENTITY: ViewerTransform = { scale: 1, x: 0, y: 0 };

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return VIEWER_MIN_SCALE;
  return Math.min(VIEWER_MAX_SCALE, Math.max(VIEWER_MIN_SCALE, scale));
}

/** Keep a zoomed image from being dragged past its own edges. Sizes are the unscaled box. */
export function clampPan(
  t: ViewerTransform,
  stage: { width: number; height: number },
  image: { width: number; height: number }
): ViewerTransform {
  const scale = clampScale(t.scale);
  if (scale <= 1) return { scale: 1, x: 0, y: 0 };
  const maxX = Math.max(0, (image.width * scale - stage.width) / 2);
  const maxY = Math.max(0, (image.height * scale - stage.height) / 2);
  return {
    scale,
    x: Math.min(maxX, Math.max(-maxX, t.x)) + 0,
    y: Math.min(maxY, Math.max(-maxY, t.y)) + 0,
  };
}

/**
 * Zoom to `nextScale` while keeping `point` (relative to the stage centre) fixed under the
 * fingers. Used by pinch (point = midpoint) and double tap / wheel (point = pointer).
 */
export function zoomAround(
  from: ViewerTransform,
  nextScale: number,
  point: { x: number; y: number }
): ViewerTransform {
  const scale = clampScale(nextScale);
  const ratio = scale / (from.scale || 1);
  return {
    scale,
    x: point.x - (point.x - from.x) * ratio,
    y: point.y - (point.y - from.y) * ratio,
  };
}

/** Double tap: zoomed in → back to 1×; otherwise zoom in around the tap. */
export function toggleDoubleTapZoom(
  from: ViewerTransform,
  point: { x: number; y: number }
): ViewerTransform {
  if (from.scale > 1.05) return { ...VIEWER_IDENTITY };
  return zoomAround(from, VIEWER_DOUBLE_TAP_SCALE, point);
}

/** -1 = previous photo (swipe right), 1 = next photo (swipe left), 0 = not a swipe. */
export function swipeDirection(dx: number, dy: number, scale: number): -1 | 0 | 1 {
  if (scale > 1.05) return 0; // panning a zoomed photo, not changing photos
  if (Math.abs(dx) < VIEWER_SWIPE_PX) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0; // mostly vertical
  return dx < 0 ? 1 : -1;
}

/** Neighbour index, or the same index at either end (no wrap-around). */
export function stepIndex(index: number, dir: -1 | 1, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, index + dir));
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, Math.floor(index) || 0));
}

/** "2/5" counter text; empty for a single photo. */
export function viewerCounter(index: number, length: number): string {
  if (length <= 1) return '';
  return `${clampIndex(index, length) + 1}/${length}`;
}
