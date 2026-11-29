/**
 * Signup attribution: which post / ad a signup came from.
 *
 * The marketing pages (estimateace.com/6-months-free.html etc.) forward the ad's
 * utm_* / fbclid params to app.estimateace.com/trial. The /trial page saves them in
 * localStorage (survives the email-confirmation link opening in a new tab) and in the
 * signup's auth user_metadata (survives a different device). The server sanitizes and
 * length-caps them again (user_metadata is user-editable) and stores them once per
 * account in public.signup_attributions (service role only).
 *
 * No personal data: only campaign labels and Meta's click id.
 */

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'] as const;
export const ATTRIBUTION_KEYS = [...UTM_KEYS, 'fbclid'] as const;
export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];
export type SignupAttribution = Partial<Record<AttributionKey, string>>;

/** Max stored length per value. fbclid tokens run ~60–200 chars. */
export const ATTRIBUTION_MAX_LENGTH: Record<AttributionKey, number> = {
  utm_source: 100,
  utm_medium: 100,
  utm_campaign: 150,
  utm_content: 150,
  fbclid: 255,
};

/** localStorage key + how long a saved click still counts (first touch, 30 days). */
export const ATTRIBUTION_STORAGE_KEY = 'ea_signup_attribution';
export const ATTRIBUTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Keep only characters that show up in campaign labels / click ids: letters, digits,
 * space and - _ . : / + | ~ ( ) % . Whitespace becomes single spaces; everything else
 * (quotes, < >, control chars, emoji) is dropped; then the value is cut to `max`.
 */
export function sanitizeAttributionValue(value: unknown, max = 150): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const cleaned = String(value)
    .slice(0, 2000)
    .replace(/\s+/g, ' ')
    .replace(/[^A-Za-z0-9 _\-.:/+|~()%]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, Math.max(0, max))
    .trim();
  return cleaned ? cleaned : null;
}

type ParamSource =
  | URLSearchParams
  | { get: (key: string) => string | null }
  | Record<string, unknown>
  | null
  | undefined;

function readParam(source: ParamSource, key: string): unknown {
  if (!source) return null;
  if (typeof (source as { get?: unknown }).get === 'function') {
    return (source as { get: (k: string) => string | null }).get(key);
  }
  return (source as Record<string, unknown>)[key];
}

/** Pull utm_source / utm_medium / utm_campaign / utm_content / fbclid out of a URL or object. */
export function parseAttribution(source: ParamSource): SignupAttribution | null {
  const out: SignupAttribution = {};
  for (const key of ATTRIBUTION_KEYS) {
    const v = sanitizeAttributionValue(readParam(source, key), ATTRIBUTION_MAX_LENGTH[key]);
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function hasAttribution(a: SignupAttribution | null | undefined): a is SignupAttribution {
  return !!a && ATTRIBUTION_KEYS.some((k) => !!a[k]);
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage || null;
  } catch {
    return null;
  }
}

/** Load a saved (non-expired) attribution. Bad / old entries are removed. */
export function loadStoredAttribution(
  storage: StorageLike | null = browserStorage(),
  now: number = Date.now()
): SignupAttribution | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { a?: unknown; at?: unknown };
    const at = Number(parsed?.at);
    if (!Number.isFinite(at) || now - at > ATTRIBUTION_TTL_MS || at - now > 60_000) {
      storage.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }
    return parseAttribution(parsed?.a as Record<string, unknown>);
  } catch {
    try {
      storage.removeItem(ATTRIBUTION_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    return null;
  }
}

/**
 * Remember the click that brought someone to /trial. First touch wins: a later visit
 * without params never wipes it, and a still-valid saved click is not overwritten.
 * Returns the attribution that is now saved (or null).
 */
export function captureAttribution(
  source: ParamSource,
  storage: StorageLike | null = browserStorage(),
  now: number = Date.now()
): SignupAttribution | null {
  const existing = loadStoredAttribution(storage, now);
  if (existing) return existing;
  const incoming = parseAttribution(source);
  if (!incoming || !storage) return incoming;
  try {
    storage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify({ a: incoming, at: now }));
  } catch {
    /* private mode / quota: still returned for this page view */
  }
  return incoming;
}

export function clearStoredAttribution(storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.removeItem(ATTRIBUTION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Attribution saved in auth user_metadata.attribution at signup (re-sanitized). */
export function attributionFromMetadata(
  user: { user_metadata?: Record<string, unknown> | null } | null | undefined
): SignupAttribution | null {
  const raw = (user?.user_metadata || {})['attribution'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return parseAttribution(raw as Record<string, unknown>);
}

/** Normalize the promo to a short label for reporting ('6mo', '2mo', or 'standard'). */
export function attributionPromoLabel(promo: unknown): string {
  const p = String(promo || '').trim().toLowerCase();
  if (p === '6mo' || p === '6months' || p === '180' || p === 'six-months') return '6mo';
  if (p === '2mo' || p === '2months' || p === '60' || p === 'two-months') return '2mo';
  return 'standard';
}

type AttributionAdmin = {
  from: (table: string) => unknown;
};
type AttributionTable = {
  upsert: (
    row: Record<string, unknown>,
    opts?: { onConflict?: string; ignoreDuplicates?: boolean }
  ) => PromiseLike<{ error?: { message?: string; code?: string } | null }>;
};

/**
 * Store the account's attribution once (first write wins). Never throws and never
 * blocks signup: if the table doesn't exist yet (migration not applied) it logs a
 * short warning without any values and returns false.
 */
export async function persistSignupAttribution(
  admin: AttributionAdmin | null | undefined,
  userId: string,
  attribution: unknown,
  promo?: unknown
): Promise<boolean> {
  try {
    if (!admin || !/^[0-9a-f-]{36}$/i.test(String(userId || ''))) return false;
    const clean =
      attribution && typeof attribution === 'object' && !Array.isArray(attribution)
        ? parseAttribution(attribution as Record<string, unknown>)
        : null;
    if (!hasAttribution(clean)) return false;
    const row: Record<string, unknown> = {
      user_id: userId,
      promo: attributionPromoLabel(promo),
      utm_source: clean.utm_source ?? null,
      utm_medium: clean.utm_medium ?? null,
      utm_campaign: clean.utm_campaign ?? null,
      utm_content: clean.utm_content ?? null,
      fbclid: clean.fbclid ?? null,
    };
    const table = admin.from('signup_attributions') as AttributionTable;
    const { error } = await table.upsert(row, { onConflict: 'user_id', ignoreDuplicates: true });
    if (error) {
      console.warn('signup attribution not saved:', error.code || 'error');
      return false;
    }
    return true;
  } catch {
    console.warn('signup attribution not saved: exception');
    return false;
  }
}
