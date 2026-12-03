/**
 * Pure helpers for components/DeviceCamera.tsx (kept DOM-free so node:test can cover them).
 *
 * - requestStreamWithFallback: getUserMedia with constraint fallbacks that NEVER hands back a
 *   stream after the camera was closed (the old code kept the camera running after "Done" when
 *   the permission prompt / camera start was still pending).
 * - computeShellBox: where the full-screen camera shell must sit so that it matches what the
 *   user can actually see (iOS keyboard / pinch-zoom / panned visual viewport), keeping the
 *   Done button on screen.
 */

export type StreamLike = { getTracks(): Array<{ stop(): void }> };

export function stopMediaStream(stream: StreamLike | null | undefined) {
  if (!stream) return;
  try {
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        /* already stopped */
      }
    });
  } catch {
    /* ignore */
  }
}

export type StreamRequestResult<S extends StreamLike> = {
  stream: S | null;
  /** True when the camera was closed / superseded while the request was pending. */
  cancelled: boolean;
  lastError: unknown;
};

/**
 * Try each constraint set in order. If `isCancelled()` turns true at any point, a stream that
 * was obtained is stopped immediately and `{ stream: null, cancelled: true }` is returned.
 */
export async function requestStreamWithFallback<S extends StreamLike, C>(
  getUserMedia: (constraints: C) => Promise<S>,
  attempts: C[],
  isCancelled: () => boolean
): Promise<StreamRequestResult<S>> {
  let lastError: unknown;
  for (const constraints of attempts) {
    if (isCancelled()) return { stream: null, cancelled: true, lastError };
    try {
      const stream = await getUserMedia(constraints);
      if (isCancelled()) {
        stopMediaStream(stream);
        return { stream: null, cancelled: true, lastError };
      }
      return { stream, cancelled: false, lastError };
    } catch (e) {
      lastError = e;
    }
  }
  return { stream: null, cancelled: isCancelled(), lastError };
}

export type VisualViewportLike = {
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
  scale?: number;
};

export type ShellBox = {
  top: number;
  left: number;
  width: number;
  height: number;
  /** True when the visible area reaches the bottom of the layout viewport (no keyboard in the way). */
  reachesBottom: boolean;
};

/**
 * Box (CSS px, fixed-position coordinates) for the camera shell so it covers exactly the visible
 * area. Returns null when the visual viewport matches the layout viewport (normal case) so the
 * stylesheet's `inset:0; 100dvh` keeps doing the work and nothing changes.
 */
export function computeShellBox(
  vv: VisualViewportLike | null | undefined,
  layoutWidth: number,
  layoutHeight: number,
  tolerance = 1.5
): ShellBox | null {
  if (!vv) return null;
  const { width, height, offsetTop, offsetLeft } = vv;
  if (![width, height, offsetTop, offsetLeft].every((n) => Number.isFinite(n)) || width <= 0 || height <= 0) {
    return null;
  }
  const same =
    Math.abs(width - layoutWidth) <= tolerance &&
    Math.abs(height - layoutHeight) <= tolerance &&
    Math.abs(offsetTop) <= tolerance &&
    Math.abs(offsetLeft) <= tolerance;
  if (same) return null;
  return {
    top: Math.round(offsetTop * 100) / 100,
    left: Math.round(offsetLeft * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
    reachesBottom: offsetTop + height >= layoutHeight - tolerance,
  };
}

/** Limit automatic preview restarts (ended track / returning from background) so we never loop. */
export const MAX_AUTO_RESTARTS = 3;
