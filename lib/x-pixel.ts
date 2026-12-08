/**
 * X (Twitter) Pixel conversion events for the app.
 *
 * Built-in defaults (public Events Manager IDs for ad account 18ce55ywfl2):
 *   pixel            rl081
 *   trial signup     tw-rl081-rl0r3
 *   promo spot claim tw-rl081-rl0r5
 *
 * The base tag is loaded in app/layout.tsx on the website only (never inside the
 * iOS / Android app). Env vars override the defaults. A kill switch turns the
 * tag and every event off:
 *   - NEXT_PUBLIC_X_PIXEL_DISABLED=1 (or true / yes), or
 *   - NEXT_PUBLIC_X_PIXEL_ID set to an empty string
 * Unset event-id env vars keep the built-in default; an empty event-id env var
 * makes that event a no-op (the base tag can still load).
 *
 * Event helpers use the same guards as the Meta Pixel:
 *   - no-op on the server (SSR) and inside the Capacitor app,
 *   - nothing is sent when the pixel is disabled / unset; if uwt.js isn't loaded yet
 *     the conversion is kept pending and sent once it loads,
 *   - once per account per browser (localStorage marker), so a reload, the
 *     ?trial=started landing, a billing poll, or a re-render can't double count.
 * No personal data is sent (no email, phone, name, company, or user id).
 * Official event shape: twq('event', EVENT_ID, { conversion_id }).
 *
 * Delivery: conversions are stored as "pending" in localStorage and handed to twq only
 * after uwt.js has loaded (twq.exe). A component in the root layout
 * (components/XPixelPendingFlush.tsx) flushes pending conversions on every website page.
 */

import { isNativeAppWindow, type PixelWindow } from '@/lib/meta-pixel';

export const DEFAULT_X_PIXEL_ID = 'rl081';
export const DEFAULT_X_EVENT_TRIAL_SIGNUP = 'tw-rl081-rl0r3';
export const DEFAULT_X_EVENT_PROMO_CLAIM = 'tw-rl081-rl0r5';

export const X_TRIAL_PIXEL_MARKER_PREFIX = 'ea_x_pixel_trial_';
export const X_PROMO_PIXEL_MARKER_PREFIX = 'ea_x_pixel_promo_';

export type Twq = (...args: unknown[]) => void;

export type XPixelWindow = PixelWindow & {
  twq?: Twq | unknown;
};

export type XPixelEnv = {
  [key: string]: string | undefined;
};

export type XPixelConfig = {
  pixelId: string;
  trialEventId: string;
  promoEventId: string;
  disabled: boolean;
};

function flagEnabled(value: unknown): boolean {
  const v = String(value || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/** Unset → default; explicit value (including "") → trimmed override. */
function overrideOrDefault(value: string | undefined, fallback: string): string {
  return value == null ? fallback : String(value).trim();
}

export function readXPixelConfig(env: XPixelEnv = process.env): XPixelConfig {
  const disabled = flagEnabled(env.NEXT_PUBLIC_X_PIXEL_DISABLED);
  const pixelId = disabled ? '' : overrideOrDefault(env.NEXT_PUBLIC_X_PIXEL_ID, DEFAULT_X_PIXEL_ID);
  return {
    pixelId,
    trialEventId: overrideOrDefault(env.NEXT_PUBLIC_X_EVENT_TRIAL_SIGNUP, DEFAULT_X_EVENT_TRIAL_SIGNUP),
    promoEventId: overrideOrDefault(env.NEXT_PUBLIC_X_EVENT_PROMO_CLAIM, DEFAULT_X_EVENT_PROMO_CLAIM),
    disabled,
  };
}

function currentWindow(): XPixelWindow | null {
  return typeof window === 'undefined' ? null : (window as unknown as XPixelWindow);
}

/** Website (not SSR, not the native app) with the X pixel present and configured. */
export function canTrackXPixel(
  win: XPixelWindow | null = currentWindow(),
  env: XPixelEnv = process.env
): boolean {
  if (!win) return false;
  if (isNativeAppWindow(win)) return false;
  if (!readXPixelConfig(env).pixelId) return false;
  return typeof win.twq === 'function';
}

export type XConversionKind = 'trial' | 'promo';

/**
 * Pending conversions survive a hard navigation (the /trial 6-month promo signup
 * redirects with window.location.href right after success). They are handed to the
 * X library only once it has loaded (window.twq.exe exists), so an event queued in
 * the base-tag stub can't be lost when the page unloads.
 * Stored locally only: { kind, conversionId, at }. No account id, no PII.
 */
export const X_PENDING_PIXEL_KEY = 'ea_x_pixel_pending_v1';
/** Window event fired when a conversion is recorded, so the flush component starts watching. */
export const X_PENDING_PIXEL_EVENT = 'ea:x-pixel-pending';
const PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type PendingConversion = {
  kind: XConversionKind;
  conversionId: string;
  at: number;
  /** Page load that recorded it; with defer, it is only sent after the next full page load. */
  doc?: string;
  defer?: boolean;
};

// Identifies this document (full page load): a random id in module state, which is
// reset on every full navigation, so "recorded before a redirect" can be detected.
let docIdCache: string | null = null;
function currentDocId(): string {
  if (docIdCache) return docIdCache;
  docIdCache = randomConversionId();
  return docIdCache;
}

/** Test-only: simulate a new full page load in the same tab. */
export function __resetXPixelDocSeqForTests(): void {
  docIdCache = null;
}

function randomConversionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `ea-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function readPending(win: XPixelWindow): PendingConversion[] {
  try {
    const raw = win.localStorage?.getItem(X_PENDING_PIXEL_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    const now = Date.now();
    return list.filter(
      (p): p is PendingConversion =>
        !!p &&
        (p.kind === 'trial' || p.kind === 'promo') &&
        typeof p.conversionId === 'string' &&
        typeof p.at === 'number' &&
        now - p.at < PENDING_MAX_AGE_MS
    );
  } catch {
    return [];
  }
}

function writePending(win: XPixelWindow, list: PendingConversion[]): void {
  try {
    if (list.length) win.localStorage?.setItem(X_PENDING_PIXEL_KEY, JSON.stringify(list));
    else win.localStorage?.setItem(X_PENDING_PIXEL_KEY, '[]');
  } catch {
    /* ignore */
  }
}

/** True once uwt.js has loaded and replaced the stub (twq.exe processes calls synchronously up to the send). */
export function isXPixelLibraryReady(win: XPixelWindow | null = currentWindow()): boolean {
  if (!win || typeof win.twq !== 'function') return false;
  return typeof (win.twq as { exe?: unknown }).exe === 'function';
}

/**
 * Hand every pending conversion to the loaded X library, once each.
 * Returns the number of events handed over. Keeps pending events when the library
 * isn't loaded yet, on the server, in the native app, or when the pixel is disabled.
 */
export function flushPendingXConversions(
  win: XPixelWindow | null = currentWindow(),
  env: XPixelEnv = process.env
): number {
  if (!win || !canTrackXPixel(win, env) || !isXPixelLibraryReady(win)) return 0;
  const pending = readPending(win);
  if (!pending.length) return 0;
  const cfg = readXPixelConfig(env);
  const keep: PendingConversion[] = [];
  let sent = 0;
  for (const p of pending) {
    if (p.defer && p.doc === currentDocId()) {
      // Recorded on this page right before a hard redirect: send it on the next page.
      keep.push(p);
      continue;
    }
    const eventId = p.kind === 'trial' ? cfg.trialEventId : cfg.promoEventId;
    if (!eventId) {
      keep.push(p); // event id emptied by env: keep until it expires
      continue;
    }
    try {
      // conversion_id: X's deduplication key (same id if this conversion is ever re-sent).
      (win.twq as Twq)('event', eventId, { conversion_id: p.conversionId });
      sent++;
    } catch {
      keep.push(p);
    }
  }
  writePending(win, keep);
  return sent;
}

/**
 * Record an X conversion once for this account in this browser, then try to send it.
 * `markerId` is the account id; it is only used locally for the once-only marker
 * and is never sent to X and never stored in the pending list.
 * Returns true only when the event was handed to the loaded X library by this call.
 * If the library isn't loaded yet (or the page is about to navigate), the conversion
 * stays pending and flushPendingXConversions() sends it later, on this or the next page.
 */
function trackXEvent(
  markerId: string,
  eventId: string,
  markerPrefix: string,
  kind: XConversionKind,
  win: XPixelWindow | null,
  env: XPixelEnv,
  deferUntilNextPage = false
): boolean {
  const id = String(markerId || '').trim();
  if (!id || !win) return false;
  if (isNativeAppWindow(win)) return false;
  const cfg = readXPixelConfig(env);
  if (!cfg.pixelId || !eventId) return false;
  const marker = `${markerPrefix}${id}`;
  try {
    if (win.localStorage?.getItem(marker)) return false;
  } catch {
    /* storage blocked: still record once for this page */
  }
  const pending = readPending(win);
  pending.push({
    kind,
    conversionId: randomConversionId(),
    at: Date.now(),
    doc: currentDocId(),
    ...(deferUntilNextPage ? { defer: true } : {}),
  });
  writePending(win, pending);
  try {
    (win as unknown as EventTarget).dispatchEvent?.(new Event(X_PENDING_PIXEL_EVENT));
  } catch {
    /* ignore */
  }
  // Once-only marker is written when the conversion is recorded, so reloads,
  // the ?trial=started landing, and billing polls never record it twice.
  try {
    win.localStorage?.setItem(marker, String(Date.now()));
  } catch {
    /* ignore */
  }
  return flushPendingXConversions(win, env) > 0;
}

/** Standard or 2-month trial signup completed (card collected, trial started). */
export function trackXTrialSignup(
  markerId: string,
  win: XPixelWindow | null = currentWindow(),
  env: XPixelEnv = process.env
): boolean {
  return trackXEvent(
    markerId,
    readXPixelConfig(env).trialEventId,
    X_TRIAL_PIXEL_MARKER_PREFIX,
    'trial',
    win,
    env
  );
}

/** promo=6mo capped offer claimed and the 6-month trial started. */
export function trackXPromoClaim(
  markerId: string,
  win: XPixelWindow | null = currentWindow(),
  env: XPixelEnv = process.env,
  options: { deferUntilNextPage?: boolean } = {}
): boolean {
  return trackXEvent(
    markerId,
    readXPixelConfig(env).promoEventId,
    X_PROMO_PIXEL_MARKER_PREFIX,
    'promo',
    win,
    env,
    !!options.deferUntilNextPage
  );
}
