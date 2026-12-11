/**
 * Live material prices for AI Price Quote — shared types, constants and helpers.
 *
 * Nathan 2026-12-11 4:01 PM ET: "search for material and just use built in pricing for
 * labor and explain that in that section". Materials come from a live Home Depot / Lowe's
 * web search (server: lib/live-material-prices.ts); labor keeps the built-in regional
 * pricing. Pure module (no server imports) so the editor, the route and the tests share it.
 *
 * Store names and product links are EDITOR ONLY. Customer surfaces (client page, PDF,
 * email) render materials through recalcBreakdownAsStored / whitelists that keep only
 * description, qty, unit, unitPrice and total.
 */

import { LIVE_QUOTE_CREDIT_COST, LIVE_QUOTE_CREDITS } from './ai-allowance';

/** Model pinned for the live search call only (the rest of AI quote keeps getXaiQuoteModel). */
export const LIVE_QUOTE_SEARCH_MODEL = 'grok-4.7';
/** web_search allowed_domains (xAI allows max 5). */
export const LIVE_QUOTE_ALLOWED_DOMAINS = ['homedepot.com', 'lowes.com'] as const;
/** Only the most expensive N materials are searched; the rest stay built-in. */
export const LIVE_QUOTE_MAX_MATERIALS = 6;
/** Abort the search after this long so the built-in fallback still fits in maxDuration (60s). */
export const LIVE_QUOTE_TIMEOUT_MS = 35_000;
/** Server-side cap on web_search invocations per quote ($5 / 1k calls). */
export const LIVE_QUOTE_MAX_TOOL_CALLS = 6;
/** Output token cap for the search answer (JSON only). */
export const LIVE_QUOTE_MAX_OUTPUT_TOKENS = 1500;
/** A live unit price must be within this multiple of the built-in price, else it's rejected. */
export const LIVE_QUOTE_PRICE_BAND = { min: 0.4, max: 2.5 } as const;
/**
 * Request limits for live quotes. dailyCapCost = total units against the shared
 * 300/day AI cap (the route already took 1 for every AI quote). perMinute is per user.
 */
export const LIVE_QUOTE_LIMITS = { dailyCapCost: 3, perMinute: 3 } as const;

/** Shown whenever the search fails, is skipped, or finds nothing usable. */
export const LIVE_PRICES_UNAVAILABLE_NOTE = 'Live prices unavailable, used built-in pricing.';
/** Short explainer under the editor breakdown. */
export const LIVE_PRICING_EXPLAINER =
  "Materials come from live Home Depot and Lowe's online prices and may differ by store. Labor uses built-in regional pricing.";

export type MaterialPriceSource = 'live' | 'builtin';

export type MaterialSourceFields = {
  priceSource?: MaterialPriceSource;
  /** "Home Depot" | "Lowe's" — derived from the URL host, never from model text. */
  store?: string;
  /** Product page on an allowed domain that appeared in the search citations. */
  url?: string;
  /** ISO timestamp the live price was checked. */
  checkedAt?: string;
  /** Retail product title (editor only). */
  productName?: string;
};

export type LiveMaterialsReason =
  | 'no_materials'
  | 'not_configured'
  | 'rate_limit'
  | 'daily_cap'
  | 'credits'
  | 'timeout'
  | 'error'
  | 'empty';

export type LiveMaterialsMeta = {
  /** live = every searched item priced live; partial = some; fallback = none (built-in quote). */
  status: 'live' | 'partial' | 'fallback';
  checkedAt: string;
  liveCount: number;
  searchedCount: number;
  reason?: LiveMaterialsReason;
  /** User-facing note (fallback note when status is fallback). */
  note: string;
  /** e.g. "Built-in regional pricing (Charlotte, NC)" or "Your saved labor rate". */
  laborLabel: string;
  /** Extra credits kept for the search (0 when refunded / skipped). */
  extraCreditsCharged: number;
};

const STORE_BY_DOMAIN: Record<string, string> = {
  'homedepot.com': 'Home Depot',
  'lowes.com': "Lowe's",
};

/** Allowed retailer domain for a URL host (subdomains OK), else null. */
export function allowedRetailDomain(host: string): string | null {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  for (const d of LIVE_QUOTE_ALLOWED_DOMAINS) {
    if (h === d || h.endsWith(`.${d}`)) return d;
  }
  return null;
}

export function storeNameForUrl(url: string): string | null {
  try {
    const d = allowedRetailDomain(new URL(url).hostname);
    return d ? STORE_BY_DOMAIN[d] : null;
  } catch {
    return null;
  }
}

/** Clean https product URL on an allowed domain (no query / hash), else null. */
export function cleanRetailUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    if (!allowedRetailDomain(u.hostname)) return null;
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `https://${u.hostname.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

/** Comparison key for citation matching: host without www + path, lowercase. */
export function citationKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = (u.pathname.replace(/\/+$/, '') || '/').toLowerCase();
    return `${host}${path}`;
  } catch {
    return null;
  }
}

/** Keep only well-formed source fields (used when a stored material is normalized). */
export function pickMaterialSourceFields(m: unknown): MaterialSourceFields {
  if (!m || typeof m !== 'object') return {};
  const r = m as Record<string, unknown>;
  const out: MaterialSourceFields = {};
  if (r.priceSource === 'live') {
    const url = cleanRetailUrl(r.url);
    const store = url ? storeNameForUrl(url) : null;
    if (!url || !store) return { priceSource: 'builtin' };
    out.priceSource = 'live';
    out.url = url;
    out.store = store;
    if (typeof r.checkedAt === 'string' && !Number.isNaN(Date.parse(r.checkedAt))) out.checkedAt = r.checkedAt;
    if (typeof r.productName === 'string' && r.productName.trim()) out.productName = r.productName.trim().slice(0, 160);
    return out;
  }
  if (r.priceSource === 'builtin') out.priceSource = 'builtin';
  return out;
}

/**
 * Copy source fields from `from[i]` onto `to[i]` when the row is unchanged (same
 * description and unit price). Edited rows drop their live source.
 */
export function carryMaterialSources<T extends { description?: string; unitPrice?: number }>(
  from: unknown[],
  to: T[]
): Array<T & MaterialSourceFields> {
  return to.map((m, i) => {
    const src = from?.[i] as Record<string, unknown> | undefined;
    if (!src) return m;
    const sameDesc = String(src.description || '').trim() === String(m.description || '').trim();
    const samePrice = Math.abs((Number(src.unitPrice) || 0) - (Number(m.unitPrice) || 0)) < 0.005;
    if (!sameDesc || !samePrice) return m;
    const fields = pickMaterialSourceFields(src);
    return Object.keys(fields).length ? { ...m, ...fields } : m;
  });
}

export function normalizeLiveMaterialsMeta(raw: unknown): LiveMaterialsMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const status = r.status === 'live' || r.status === 'partial' || r.status === 'fallback' ? r.status : null;
  if (!status) return null;
  return {
    status,
    checkedAt: typeof r.checkedAt === 'string' ? r.checkedAt : '',
    liveCount: Math.max(0, Math.floor(Number(r.liveCount) || 0)),
    searchedCount: Math.max(0, Math.floor(Number(r.searchedCount) || 0)),
    reason: typeof r.reason === 'string' ? (r.reason as LiveMaterialsReason) : undefined,
    note: String(r.note || '').slice(0, 300),
    laborLabel: String(r.laborLabel || 'Built-in regional pricing').slice(0, 120),
    extraCreditsCharged: Math.max(0, Math.floor(Number(r.extraCreditsCharged) || 0)),
  };
}

/** "Dec 11, 2026" in Eastern time (the app's business time zone). */
export function formatCheckedDate(iso: string | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

// ---- Per-account setting (Profile → "Live online material prices", default OFF) ----
// Stored on the company profile JSON (estimates row SETTINGS-<owner id>, `profile` column),
// like the other Profile toggles — no migration. The server re-reads it on every quote.

/** Profile JSON key. */
export const LIVE_PRICES_PROFILE_KEY = 'liveMaterialPricesEnabled';
/** Credit numbers shown in the toggle and under the price button (from LIVE_QUOTE_CREDIT_COST). */
export const LIVE_PRICES_CREDITS_COPY = { live: LIVE_QUOTE_CREDIT_COST, builtIn: LIVE_QUOTE_CREDITS.upfront } as const;
export const LIVE_PRICES_SETTING_LABEL = 'Live online material prices';
export const LIVE_PRICES_SETTING_HELP = `Searches online stores for current material prices. Labor still uses built-in regional rates. Uses ${LIVE_PRICES_CREDITS_COPY.live} EA credits per quote instead of ${LIVE_PRICES_CREDITS_COPY.builtIn}.`;
/** Small line under the AI Price Quote button when the setting is on. */
export const LIVE_PRICES_BUTTON_HINT = `Live prices · ${LIVE_PRICES_CREDITS_COPY.live} credits`;

/** True only when the profile explicitly turned live prices on (default OFF). */
export function liveMaterialPricesEnabled(profile: unknown): boolean {
  if (!profile || typeof profile !== 'object') return false;
  return (profile as Record<string, unknown>)[LIVE_PRICES_PROFILE_KEY] === true;
}
