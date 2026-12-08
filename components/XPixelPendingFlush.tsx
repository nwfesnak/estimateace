'use client';

import { useEffect } from 'react';
import {
  flushPendingXConversions,
  isXPixelLibraryReady,
  X_PENDING_PIXEL_EVENT,
  X_PENDING_PIXEL_KEY,
} from '@/lib/x-pixel';

/**
 * Sends X Pixel conversions that were recorded as "pending" (e.g. a 6-month promo
 * claim right before /trial redirected to the app). Waits until uwt.js has loaded
 * (window.twq.exe), polling briefly, and retries when the tab is hidden / unloading
 * if the library is ready by then. Website only; a no-op in the native app.
 */
export function XPixelPendingFlush() {
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let started = Date.now();

    const hasPending = () => {
      try {
        const raw = window.localStorage.getItem(X_PENDING_PIXEL_KEY);
        if (!raw) return false;
        const list = JSON.parse(raw);
        return Array.isArray(list) && list.length > 0;
      } catch {
        return false;
      }
    };

    const tick = () => {
      if (stopped) return;
      if (!hasPending()) return;
      if (isXPixelLibraryReady()) {
        flushPendingXConversions();
        // Anything left is deferred to the next full page load.
        return;
      }
      // uwt.js loads async; give it up to 30 s on this page.
      if (Date.now() - started < 30_000) timer = setTimeout(tick, 250);
    };

    const onLeave = () => {
      if (hasPending() && isXPixelLibraryReady()) flushPendingXConversions();
    };

    const onRecorded = () => {
      started = Date.now();
      if (timer) clearTimeout(timer);
      tick();
    };

    tick();
    window.addEventListener(X_PENDING_PIXEL_EVENT, onRecorded);
    window.addEventListener('pagehide', onLeave);
    document.addEventListener('visibilitychange', onLeave);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(X_PENDING_PIXEL_EVENT, onRecorded);
      window.removeEventListener('pagehide', onLeave);
      document.removeEventListener('visibilitychange', onLeave);
    };
  }, []);

  return null;
}
