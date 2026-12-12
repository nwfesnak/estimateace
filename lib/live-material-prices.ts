/**
 * Live material prices for AI Price Quote (server).
 *
 * One xAI Responses call with the built-in web_search tool, limited to homedepot.com and
 * lowes.com, prices the top materials of the built-in template quote. Every live price is
 * checked before use:
 *   - its URL is on an allowed domain AND appears in the response citations,
 *   - its unit price is within LIVE_QUOTE_PRICE_BAND of the built-in price.
 * Anything that fails keeps the built-in price. Labor is never searched: it stays the
 * built-in regional labor (hours × regional or saved rate) from the template quote.
 *
 * Live total = live/built-in materials (NOT re-clamped to the 18–42% share) + built-in labor.
 * If the search fails, is skipped, or nothing validates, the built-in quote is returned
 * unchanged with LIVE_PRICES_UNAVAILABLE_NOTE and the extra credits are refunded.
 */
import { responsesReasoningFields } from './xai-config';
import { materialLine, roundMoney, type LockedQuote, type QuoteMaterial } from './quote-formulas';
import type { RegionalPricing } from './ai-quote-region';
import {
  LIVE_PRICES_UNAVAILABLE_NOTE,
  LIVE_PRICING_EXPLAINER,
  LIVE_QUOTE_ALLOWED_DOMAINS,
  LIVE_QUOTE_MAX_MATERIALS,
  LIVE_QUOTE_MAX_OUTPUT_TOKENS,
  LIVE_QUOTE_MAX_TOOL_CALLS,
  LIVE_QUOTE_PRICE_BAND,
  LIVE_QUOTE_SEARCH_MODEL,
  LIVE_QUOTE_TIMEOUT_MS,
  citationKey,
  cleanRetailUrl,
  storeNameForUrl,
  type LiveMaterialsMeta,
  type LiveMaterialsReason,
  type MaterialSourceFields,
} from './live-materials-shared';

export const XAI_RESPONSES_URL = 'https://api.x.ai/v1/responses';

export type LiveQuoteMaterial = QuoteMaterial & MaterialSourceFields;

export type LivePriceCandidate = {
  index: number;
  unitPrice: number;
  url: string;
  productName?: string;
};

export type ValidatedLivePrice = {
  index: number;
  unitPrice: number;
  url: string;
  store: string;
  productName?: string;
};

export type RejectedLivePrice = { index: number; reason: 'bad_index' | 'bad_url' | 'not_cited' | 'bad_price' | 'out_of_band' | 'duplicate' };

/** Indexes of the most expensive searchable materials (lump "lot" items stay built-in). */
export function pickMaterialsForSearch(materials: QuoteMaterial[], max = LIVE_QUOTE_MAX_MATERIALS): number[] {
  return materials
    .map((m, index) => ({ m, index }))
    .filter(({ m }) => {
      const unit = String(m.unit || '').trim().toLowerCase();
      return m.description?.trim() && Number(m.qty) > 0 && Number(m.unitPrice) > 0 && unit !== 'lot' && unit !== 'job';
    })
    .sort((a, b) => (Number(b.m.total) || 0) - (Number(a.m.total) || 0))
    .slice(0, Math.max(0, max))
    .map(({ index }) => index);
}

const SYSTEM_PROMPT = `You look up current online shelf prices on homedepot.com and lowes.com for a residential contractor's material list.
Use web search. For each numbered material, find ONE matching mid-grade product page on homedepot.com or lowes.com and read its listed price.
Convert the price to the requested unit (example: a 5-gallon bucket at $150 is $30 per gallon; a box of 20 SF at $50 is $2.50 per SF).
Only use prices you actually saw on the product page. Never guess or estimate. Skip any material you cannot find.
Return ONLY JSON, no prose:
{"items":[{"index":0,"productName":"...","url":"https://www.homedepot.com/p/...","unitPrice":12.34}]}`;

export function buildLiveSearchRequest(
  materials: QuoteMaterial[],
  indexes: number[],
  regional: Pick<RegionalPricing, 'city' | 'state'>
): Record<string, unknown> {
  const list = indexes
    .map((i) => {
      const m = materials[i];
      return `${i}. ${String(m.description).slice(0, 160)} — price per ${String(m.unit || 'ea').slice(0, 20)}`;
    })
    .join('\n');
  const where = [regional.city, regional.state].filter(Boolean).join(', ');
  const userLocation: Record<string, string> = { type: 'approximate', country: 'US' };
  if (regional.city) userLocation.city = regional.city;
  if (regional.state) userLocation.region = regional.state;
  return {
    model: LIVE_QUOTE_SEARCH_MODEL,
    store: false,
    max_output_tokens: LIVE_QUOTE_MAX_OUTPUT_TOKENS,
    max_tool_calls: LIVE_QUOTE_MAX_TOOL_CALLS,
    ...responsesReasoningFields(LIVE_QUOTE_SEARCH_MODEL),
    input: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `Job location: ${where || 'United States'}\nMaterials:\n${list}` },
    ],
    tools: [
      {
        type: 'web_search',
        filters: { allowed_domains: [...LIVE_QUOTE_ALLOWED_DOMAINS] },
        user_location: userLocation,
      },
    ],
  };
}

/** Text + every cited URL (top-level citations and url_citation annotations). */
export function parseLiveSearchResponse(json: unknown): { text: string; citations: string[] } {
  const data = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
  const citations: string[] = [];
  const pushUrl = (u: unknown) => {
    if (typeof u === 'string') citations.push(u);
    else if (u && typeof u === 'object' && typeof (u as { url?: unknown }).url === 'string') {
      citations.push((u as { url: string }).url);
    }
  };
  if (Array.isArray(data.citations)) data.citations.forEach(pushUrl);
  const chunks: string[] = [];
  if (typeof data.output_text === 'string') chunks.push(data.output_text);
  for (const item of Array.isArray(data.output) ? data.output : []) {
    if (!item || typeof item !== 'object') continue;
    for (const part of Array.isArray((item as { content?: unknown }).content) ? (item as { content: unknown[] }).content : []) {
      if (!part || typeof part !== 'object') continue;
      const p = part as { text?: unknown; annotations?: unknown };
      if (typeof p.text === 'string' && !chunks.includes(p.text)) chunks.push(p.text);
      if (Array.isArray(p.annotations)) {
        for (const a of p.annotations) {
          if (a && typeof a === 'object' && (a as { type?: unknown }).type === 'url_citation') pushUrl(a);
        }
      }
    }
  }
  return { text: chunks.join('\n').trim(), citations };
}

export function parseLiveCandidates(text: string): LivePriceCandidate[] {
  const cleaned = String(text || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '');
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]) as { items?: unknown };
    if (!Array.isArray(parsed.items)) return [];
    return parsed.items
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r) => ({
        index: Number(r.index),
        unitPrice: Number(typeof r.unitPrice === 'string' ? r.unitPrice.replace(/[$,\s]/g, '') : r.unitPrice),
        url: String(r.url || ''),
        productName: typeof r.productName === 'string' ? r.productName : undefined,
      }));
  } catch {
    return [];
  }
}

/** Keep only cited, allowed-domain, in-band prices for the searched indexes. */
export function validateLivePrices(
  candidates: LivePriceCandidate[],
  materials: QuoteMaterial[],
  searched: number[],
  citations: string[],
  band = LIVE_QUOTE_PRICE_BAND
): { accepted: ValidatedLivePrice[]; rejected: RejectedLivePrice[] } {
  const cited = new Set(citations.map(citationKey).filter((k): k is string => !!k));
  const allowed = new Set(searched);
  const seen = new Set<number>();
  const accepted: ValidatedLivePrice[] = [];
  const rejected: RejectedLivePrice[] = [];
  for (const c of candidates) {
    if (!Number.isInteger(c.index) || !allowed.has(c.index)) {
      rejected.push({ index: c.index, reason: 'bad_index' });
      continue;
    }
    if (seen.has(c.index)) {
      rejected.push({ index: c.index, reason: 'duplicate' });
      continue;
    }
    const url = cleanRetailUrl(c.url);
    const store = url ? storeNameForUrl(url) : null;
    if (!url || !store) {
      rejected.push({ index: c.index, reason: 'bad_url' });
      continue;
    }
    const key = citationKey(c.url);
    if (!key || !cited.has(key)) {
      rejected.push({ index: c.index, reason: 'not_cited' });
      continue;
    }
    if (!Number.isFinite(c.unitPrice) || c.unitPrice <= 0) {
      rejected.push({ index: c.index, reason: 'bad_price' });
      continue;
    }
    const ref = Number(materials[c.index]?.unitPrice) || 0;
    const ratio = ref > 0 ? c.unitPrice / ref : 0;
    if (!(ratio >= band.min && ratio <= band.max)) {
      rejected.push({ index: c.index, reason: 'out_of_band' });
      continue;
    }
    seen.add(c.index);
    accepted.push({
      index: c.index,
      unitPrice: roundMoney(c.unitPrice),
      url,
      store,
      productName: c.productName?.trim().slice(0, 160) || undefined,
    });
  }
  return { accepted, rejected };
}

export type LiveSearchResult =
  | { ok: true; accepted: ValidatedLivePrice[]; rejected: RejectedLivePrice[] }
  | { ok: false; reason: Extract<LiveMaterialsReason, 'timeout' | 'error' | 'empty'> };

/** The single xAI web_search call. Never throws. */
export async function searchLiveMaterialPrices(input: {
  materials: QuoteMaterial[];
  indexes: number[];
  regional: Pick<RegionalPricing, 'city' | 'state'>;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<LiveSearchResult> {
  const doFetch = input.fetchImpl || fetch;
  const body = buildLiveSearchRequest(input.materials, input.indexes, input.regional);
  let json: unknown;
  try {
    const res = await doFetch(XAI_RESPONSES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? LIVE_QUOTE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn('live materials xAI:', res.status);
      return { ok: false, reason: 'error' };
    }
    json = await res.json();
  } catch (e) {
    const name = e && typeof e === 'object' ? (e as { name?: string }).name : '';
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, reason: 'timeout' };
    console.warn('live materials xAI:', e instanceof Error ? e.message : e);
    return { ok: false, reason: 'error' };
  }
  const { text, citations } = parseLiveSearchResponse(json);
  const candidates = parseLiveCandidates(text);
  const { accepted, rejected } = validateLivePrices(candidates, input.materials, input.indexes, citations);
  if (!accepted.length) return { ok: false, reason: 'empty' };
  return { ok: true, accepted, rejected };
}

export type LiveQuoteFields = Pick<
  LockedQuote,
  'unitPrice' | 'total' | 'materialsCostTotal' | 'laborCostTotal' | 'laborBreakdown'
> & { materials: LiveQuoteMaterial[] };

/** Live materials + built-in labor. No 18–42% share clamp in live mode. */
export function applyLivePrices(quote: LockedQuote, accepted: ValidatedLivePrice[], checkedAt: string): LiveQuoteFields {
  const byIndex = new Map(accepted.map((a) => [a.index, a]));
  const materials: LiveQuoteMaterial[] = quote.materials.map((m, i) => {
    const live = byIndex.get(i);
    if (!live) return { ...m, priceSource: 'builtin' };
    const line = materialLine(m.description, m.qty, m.unit, live.unitPrice);
    return {
      ...line,
      priceSource: 'live',
      store: live.store,
      url: live.url,
      checkedAt,
      ...(live.productName ? { productName: live.productName } : {}),
    };
  });
  const materialsCostTotal = roundMoney(materials.reduce((s, m) => s + m.total, 0));
  const labor = { ...quote.laborBreakdown };
  const laborCostTotal = roundMoney(labor.total);
  const total = roundMoney(materialsCostTotal + laborCostTotal);
  const qty = Math.max(1, Number(quote.suggestedQty) || 1);
  return {
    materials,
    materialsCostTotal,
    laborBreakdown: labor,
    laborCostTotal,
    total,
    unitPrice: roundMoney(total / qty),
  };
}

export type LiveQuoteDeps = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** Per-user live-quote per-minute limiter: true when allowed. */
  allowPerMinute: () => boolean;
  /** Extra daily-cap units; return a non-null value (429) when over the cap. */
  reserveDailyExtra: () => Promise<unknown | null>;
  /** Extra EA credits; return a Response (402) when the wallet can't cover them. */
  reserveExtraCredits: () => Promise<Response | null>;
  /** Give back ONLY the extra credits. */
  refundExtraCredits: () => Promise<unknown>;
};

export type LiveQuoteOutcome = {
  meta: LiveMaterialsMeta;
  /** Present when live prices were applied; otherwise use the built-in quote as-is. */
  fields: LiveQuoteFields | null;
};

export function laborLabelFor(regional: Pick<RegionalPricing, 'label'>, savedRate: boolean): string {
  return savedRate ? 'Your saved labor rate' : `Built-in regional pricing${regional.label ? ` (${regional.label})` : ''}`;
}

/** Orchestrate limits → credits → search → validate → apply / fallback. Never throws. */
export async function runLiveMaterialsQuote(input: {
  quote: LockedQuote;
  regional: Pick<RegionalPricing, 'city' | 'state' | 'label'>;
  savedLaborRate: boolean;
  extraCredits: number;
  deps: LiveQuoteDeps;
}): Promise<LiveQuoteOutcome> {
  const { quote, regional, deps } = input;
  const checkedAt = (deps.now ? deps.now() : new Date()).toISOString();
  const laborLabel = laborLabelFor(regional, input.savedLaborRate);
  const indexes = pickMaterialsForSearch(quote.materials);
  const fallback = (reason: LiveMaterialsReason, extra = ''): LiveQuoteOutcome => ({
    fields: null,
    meta: {
      status: 'fallback',
      checkedAt,
      liveCount: 0,
      searchedCount: indexes.length,
      reason,
      note: extra ? `${LIVE_PRICES_UNAVAILABLE_NOTE} ${extra}` : LIVE_PRICES_UNAVAILABLE_NOTE,
      laborLabel,
      extraCreditsCharged: 0,
    },
  });

  if (!indexes.length) return fallback('no_materials');
  if (!deps.apiKey) return fallback('not_configured');
  if (!deps.allowPerMinute()) return fallback('rate_limit', 'Live prices are limited to a few quotes per minute.');
  try {
    if (await deps.reserveDailyExtra()) return fallback('daily_cap', 'Daily live-price limit reached.');
  } catch {
    return fallback('error');
  }
  let creditsBlock: Response | null = null;
  try {
    creditsBlock = await deps.reserveExtraCredits();
  } catch {
    return fallback('error');
  }
  if (creditsBlock) {
    return fallback('credits', `Live prices need ${input.extraCredits} more AI credits.`);
  }

  const result = await searchLiveMaterialPrices({
    materials: quote.materials,
    indexes,
    regional,
    apiKey: deps.apiKey,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.timeoutMs,
  });
  if (!result.ok) {
    try {
      await deps.refundExtraCredits();
    } catch {
      /* best effort */
    }
    return fallback(result.reason);
  }
  const fields = applyLivePrices(quote, result.accepted, checkedAt);
  const liveCount = result.accepted.length;
  return {
    fields,
    meta: {
      status: liveCount >= indexes.length ? 'live' : 'partial',
      checkedAt,
      liveCount,
      searchedCount: indexes.length,
      note: LIVE_PRICING_EXPLAINER,
      laborLabel,
      extraCreditsCharged: input.extraCredits,
    },
  };
}

/**
 * Route gate: live mode runs only when the client asked for it, the quote has no photo,
 * AND the account's Profile setting "Live online material prices" is on (server-checked).
 * Returns null otherwise — the caller keeps today's built-in text_quote (2 credits).
 */
export async function maybeRunLiveMaterialsQuote(input: {
  requested: boolean;
  hasPhoto: boolean;
  resolveOwnerId: () => Promise<string>;
  settingEnabled: (ownerId: string) => Promise<boolean>;
  quote: LockedQuote;
  regional: Pick<RegionalPricing, 'city' | 'state' | 'label'>;
  savedLaborRate: boolean;
  extraCredits: number;
  deps: (ownerId: string) => LiveQuoteDeps;
}): Promise<LiveQuoteOutcome | null> {
  if (!input.requested || input.hasPhoto) return null;
  const ownerId = await input.resolveOwnerId();
  if (!ownerId) return null;
  let on = false;
  try {
    on = await input.settingEnabled(ownerId);
  } catch {
    on = false;
  }
  if (!on) return null;
  return runLiveMaterialsQuote({
    quote: input.quote,
    regional: input.regional,
    savedLaborRate: input.savedLaborRate,
    extraCredits: input.extraCredits,
    deps: input.deps(ownerId),
  });
}
