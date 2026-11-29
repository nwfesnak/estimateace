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
 *   - no-op when the pixel is disabled / unset, or when twq isn't on the page,
 *   - once per account per browser (localStorage marker), so a reload, the
 *     ?trial=started landing, a billing poll, or a re-render can't double count.
 * No personal data is sent (no email, phone, name, company, or user id).
 * Official event shape: twq('event', EVENT_ID, {}).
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

/**
 * Fire an X conversion event once for this account in this browser.
 * `markerId` is the account id; it is only used locally for the once-only marker
 * and is never sent to X. Returns true only when the event was fired by this call.
 * The event is a no-op when its event id is unset.
 */
function trackXEvent(
  markerId: string,
  eventId: string,
  markerPrefix: string,
  win: XPixelWindow | null,
  env: XPixelEnv
): boolean {
  const id = String(markerId || '').trim();
  if (!id || !eventId || !canTrackXPixel(win, env) || !win) return false;
  const marker = `${markerPrefix}${id}`;
  try {
    if (win.localStorage?.getItem(marker)) return false;
  } catch {
    /* storage blocked: still fire once for this page */
  }
  const twq = win.twq as Twq;
  try {
    // Official event snippet uses an empty object. Never pass email, phone,
    // name, company, conversion emails, or the account id.
    twq('event', eventId, {});
  } catch {
    return false;
  }
  try {
    win.localStorage?.setItem(marker, String(Date.now()));
  } catch {
    /* ignore */
  }
  return true;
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
    win,
    env
  );
}

/** promo=6mo capped offer claimed and the 6-month trial started. */
export function trackXPromoClaim(
  markerId: string,
  win: XPixelWindow | null = currentWindow(),
  env: XPixelEnv = process.env
): boolean {
  return trackXEvent(
    markerId,
    readXPixelConfig(env).promoEventId,
    X_PROMO_PIXEL_MARKER_PREFIX,
    win,
    env
  );
}
