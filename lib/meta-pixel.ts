/**
 * Meta Pixel conversion events for the app (pixel 3714943865320390).
 *
 * The pixel itself is loaded in app/layout.tsx on the website only (never inside the
 * iOS / Android app). These helpers fire signup conversions with the same guards:
 *   - no-op on the server (SSR) and inside the Capacitor app,
 *   - no-op when fbq isn't on the page (blocked / not loaded),
 *   - once per account per browser (localStorage marker), so a reload, the
 *     ?trial=started landing and the billing poll can't double count.
 * No personal data is sent (no email, phone, name or user id).
 */

import { isNativeUserAgent } from '@/lib/native-app-shared';

export const META_PIXEL_ID = '3714943865320390';
export const SIGNUP_PIXEL_MARKER_PREFIX = 'ea_pixel_signup_';

type Fbq = (...args: unknown[]) => void;

export type PixelWindow = {
  fbq?: Fbq | unknown;
  localStorage?: Pick<Storage, 'getItem' | 'setItem'>;
  document?: { documentElement?: { classList?: { contains: (c: string) => boolean } } };
  navigator?: { userAgent?: string };
  Capacitor?: { isNativePlatform?: () => boolean };
};

function currentWindow(): PixelWindow | null {
  return typeof window === 'undefined' ? null : (window as unknown as PixelWindow);
}

/** True inside the iOS / Android (Capacitor) app. */
export function isNativeAppWindow(win: PixelWindow | null): boolean {
  if (!win) return false;
  try {
    if (win.document?.documentElement?.classList?.contains('native-app')) return true;
    if (typeof win.Capacitor?.isNativePlatform === 'function' && win.Capacitor.isNativePlatform()) {
      return true;
    }
    if (isNativeUserAgent(win.navigator?.userAgent)) return true;
  } catch {
    return false;
  }
  return false;
}

/** Website (not SSR, not the native app) with the pixel present. */
export function canTrackPixel(win: PixelWindow | null = currentWindow()): boolean {
  if (!win) return false;
  if (isNativeAppWindow(win)) return false;
  return typeof win.fbq === 'function';
}

export type SignupOffer = '6mo' | '2mo' | 'standard';

/**
 * Fire CompleteRegistration + Lead once for a successful signup. `markerId` is the
 * account id; it is only used locally for the once-only marker and never sent to Meta.
 * Returns true only when the events were fired by this call.
 */
export function trackSignupConversion(
  markerId: string,
  offer: SignupOffer,
  win: PixelWindow | null = currentWindow()
): boolean {
  const id = String(markerId || '').trim();
  if (!id || !canTrackPixel(win) || !win) return false;
  const marker = `${SIGNUP_PIXEL_MARKER_PREFIX}${id}`;
  try {
    if (win.localStorage?.getItem(marker)) return false;
  } catch {
    /* storage blocked: still fire once for this page */
  }
  const fbq = win.fbq as Fbq;
  const params = {
    content_name: offer === '6mo' ? '6-month free trial' : offer === '2mo' ? '2-month free trial' : 'free trial',
    content_category: 'signup',
    status: 'trial_started',
  };
  try {
    fbq('track', 'CompleteRegistration', params);
    fbq('track', 'Lead', params);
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
