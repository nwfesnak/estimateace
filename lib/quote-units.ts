import type { RegionalPricing } from './ai-quote-region';
import { capSmallRepairUnitPrice, isSmallRepairScope } from './small-job-pricing';
import { blendWithTaskMarket } from './task-market-pricing';

const roundMoney = (n: number) => Math.round(n * 100) / 100;

export type WholeHomePaintScope = {
  floorSqft: number;
  ceilingFt: number;
  coats: number;
};

/** Home floor sqft in description — not the same as paintable wall/ceiling sqft. */
export function detectWholeHomeInteriorPaint(description: string): WholeHomePaintScope | null {
  const text = description.toLowerCase();
  if (!/paint|painting|primer|coat/i.test(text)) return null;
  if (
    !/(home|house|ranch|residence|interior|whole|entire|single[\s-]?story|1[\s-]?story|bungalow|craftsman|townhome|townhouse|condo|apartment|flat|\d[\s-]*bed|\d[\s-]*bath|bedroom|bathroom)/i.test(
      text
    )
  ) {
    return null;
  }

  const sqft = parsePrimaryFloorSqft(description);
  if (!sqft || sqft < 400 || sqft > 20000) return null;

  let ceilingFt = 8;
  const ceilMatch = text.match(
    /(\d+(?:\.\d+)?)\s*(?:ft|foot|')\s*(?:ceil|ceiling)|ceil(?:ing)?\s*(?:height\s*)?(?:of\s*)?(\d+(?:\.\d+)?)\s*(?:ft|foot|')?/i
  );
  if (ceilMatch) {
    ceilingFt = Number(ceilMatch[1] || ceilMatch[2]) || 8;
  }
  ceilingFt = Math.max(7, Math.min(20, ceilingFt));

  let coats = 1;
  if (/three\s*coat|3\s*coat|third\s*coat/i.test(text)) coats = 3;
  else if (
    /two\s*coat|2\s*coat|second\s*coat|dual[\s-]*coat|double[\s-]*coat|2[\s-]*coat|full\s*coats?/i.test(
      text
    )
  ) {
    coats = 2;
  }

  return { floorSqft: sqft, ceilingFt, coats };
}

/** Estimate interior wall + ceiling paintable area from home floor sqft and ceiling height. */
export function estimateInteriorPaintableSqft(floorSqft: number, ceilingFt: number): number {
  const ceilingFactor = ceilingFt / 8;
  const wallFactor = 2.15 * ceilingFactor;
  return Math.round(floorSqft * (wallFactor + 1));
}

export const BILLING_SF = 'SF';
export const BILLING_UNIT = 'Unit';

/** Line-item unit suggestions in the estimate editor. */
export const LINE_ITEM_UNITS = [
  BILLING_SF,
  BILLING_UNIT,
  'sqft',
  'ea',
  'pieces',
  'lf',
  'ln ft',
  'sq yd',
  'cu yd',
  'gallons',
  'lbs',
  'tons',
  'bags',
  'rolls',
  'sheets',
  'boxes',
  'sets',
  'hours',
  'days',
  'lot',
  'job',
  'in',
  'ft',
] as const;

export type SqftJobType =
  | 'interior_paint_whole_home'
  | 'interior_paint'
  | 'exterior_paint'
  | 'roofing'
  | 'flooring_lvp'
  | 'flooring_tile'
  | 'flooring_hardwood'
  | 'flooring_carpet'
  | 'flooring_general'
  | 'drywall'
  | 'siding'
  | 'stucco'
  | 'insulation'
  | 'general_sqft';

/** Mid-market 2026 US installed contractor rates per sqft (national baseline). */
const MID_MARKET_SQFT_RATES: Record<SqftJobType, number> = {
  // Installed paint mid-market 2025–2026 (not DIY materials-only)
  interior_paint_whole_home: 2.35,
  interior_paint: 1.95,
  exterior_paint: 2.35,
  roofing: 4.9,
  flooring_lvp: 3.1,
  flooring_tile: 4.75,
  flooring_hardwood: 6.25,
  flooring_carpet: 3.85,
  flooring_general: 2.95,
  // Full hang + tape/finish mid-market; demo + paint scopes run higher via labor rebuild
  drywall: 8.75,
  siding: 5.1,
  stucco: 7.5,
  insulation: 2.05,
  general_sqft: 3.1,
};

export type SqftBillingContext = {
  jobType: SqftJobType;
  sqft: number;
  ceilingFactor: number;
  coatFactor: number;
};

export type QuoteLineStructure = {
  suggestedQty: number;
  unit: typeof BILLING_SF | typeof BILLING_UNIT;
  unitPrice: number;
  total: number;
  billingMode: 'sqft' | 'unit';
  sqftJobType?: SqftJobType;
};

const UNIT_ALIASES: Record<string, string> = {
  sf: BILLING_SF,
  sqft: BILLING_SF,
  'sq ft': BILLING_SF,
  'sq. ft': BILLING_SF,
  'square feet': BILLING_SF,
  'square foot': BILLING_SF,
  unit: BILLING_UNIT,
  units: BILLING_UNIT,
  ea: BILLING_UNIT,
  each: BILLING_UNIT,
  job: BILLING_UNIT,
  lot: BILLING_UNIT,
  lump: BILLING_UNIT,
  'lump sum': BILLING_UNIT,
  ls: BILLING_UNIT,
  project: BILLING_UNIT,
};

export function getLineItemUnitOptions(currentUnit?: string): string[] {
  const trimmed = (currentUnit || '').trim();
  if (!trimmed) return [...LINE_ITEM_UNITS];
  const exists = LINE_ITEM_UNITS.some(u => u.toLowerCase() === trimmed.toLowerCase());
  return exists ? [...LINE_ITEM_UNITS] : [trimmed, ...LINE_ITEM_UNITS];
}

/** All explicit sqft mentions in a description (in order). */
export function parseAllSqftFromDescription(description: string): number[] {
  const text = String(description || '');
  const out: number[] = [];
  const re =
    /(\d[\d,]*)\s*(?:sq\.?\s*ft|sqft|sf|square\s*feet|square\s*foot|sq\s*fr)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}

/**
 * Prefer home / floor area over a small wall callout.
 * Example: "240 sq ft wall" + "1,567 sq ft, 3-bedroom home" → 1567.
 */
export function parsePrimaryFloorSqft(description: string): number | null {
  const text = String(description || '');
  const all = parseAllSqftFromDescription(text);
  if (!all.length) return null;

  // SF near home / bedroom / bath / residence language
  const homeRe =
    /(\d[\d,]*)\s*(?:sq\.?\s*ft|sqft|sf|square\s*feet|square\s*foot)\b([^.]{0,80}?(?:home|house|residence|ranch|condo|apartment|bedroom|bath|interior))|((?:home|house|residence|ranch|condo|apartment|bedroom|bath|interior)[^.]{0,80}?)(\d[\d,]*)\s*(?:sq\.?\s*ft|sqft|sf|square\s*feet|square\s*foot)\b/gi;
  const homeHits: number[] = [];
  let hm: RegExpExecArray | null;
  while ((hm = homeRe.exec(text)) !== null) {
    const raw = hm[1] || hm[4];
    const n = Number(String(raw || '').replace(/,/g, ''));
    if (Number.isFinite(n) && n >= 400) homeHits.push(n);
  }
  if (homeHits.length) return Math.max(...homeHits);

  // Largest SF ≥ 400 (typical home floor) wins over small wall patches
  const large = all.filter((n) => n >= 400);
  if (large.length) return Math.max(...large);

  return Math.max(...all);
}

/** Backward-compatible: returns primary floor / largest meaningful SF (not always first match). */
export function parseSqftFromDescription(description: string): number | null {
  return parsePrimaryFloorSqft(description);
}

function parseCeilingFactor(description: string): number {
  const text = description.toLowerCase();
  const match = text.match(
    /(\d+(?:\.\d+)?)\s*(?:ft|foot|')\s*(?:ceil|ceiling)|ceil(?:ing)?\s*(?:height\s*)?(?:of\s*)?(\d+(?:\.\d+)?)/i
  );
  const ceilingFt = match ? Number(match[1] || match[2]) || 8 : 8;
  return Math.max(0.9, Math.min(1.35, ceilingFt / 8));
}

function parseCoatFactor(description: string): number {
  const text = description.toLowerCase();
  if (/three\s*coat|3\s*coat|third\s*coat/i.test(text)) return 2.15;
  if (
    /two\s*coat|2\s*coat|second\s*coat|dual[\s-]*coat|double[\s-]*coat|2[\s-]*coat/i.test(
      text
    )
  ) {
    return 1.58;
  }
  return 1;
}

/**
 * Prevent catastrophic double-counting: AI/memory sometimes returns a FULL JOB total
 * as unitPrice while suggestedQty is already SF (e.g. $2,971 × 1,200 = $3.5M).
 * Returns a sane per-unit price for line math (total = unitPrice × qty).
 */
export function coercePerUnitPrice(
  unitPrice: number,
  suggestedQty: number,
  options?: {
    marketUnitPrice?: number;
    maxPerUnit?: number;
    description?: string;
  }
): number {
  let price = roundMoney(Math.max(0, Number(unitPrice) || 0));
  const qty = Math.max(1, Number(suggestedQty) || 1);
  if (price <= 0) return 0;
  if (qty <= 1) return price;

  const market = options?.marketUnitPrice != null ? Number(options.marketUnitPrice) : 0;
  const desc = String(options?.description || '');
  const isPaint = /paint|painting|primer|coat/i.test(desc);
  // Residential paint installed is almost never > ~$8–12/SF; exterior+interior dual coat ~$4–8/SF
  const paintCap = 12;
  const defaultCap = options?.maxPerUnit ?? (isPaint ? paintCap : 80);

  // Full job total mistaken for $/SF: e.g. $2,971 with qty 1,200
  if (market > 0 && price > market * 6) {
    const asFullJobPerUnit = roundMoney(price / qty);
    // Prefer market when "per unit from full job" is still wild
    if (asFullJobPerUnit > market * 3) {
      price = market;
    } else if (Math.abs(price - market * qty) < market * qty * 0.55 || price > market * 8) {
      price = asFullJobPerUnit > 0 && asFullJobPerUnit < market * 3 ? asFullJobPerUnit : market;
    }
  } else if (price > defaultCap && qty >= 50) {
    // No market but absurdly high per-SF for area work
    const divided = roundMoney(price / qty);
    if (divided > 0.25 && divided <= defaultCap) {
      price = divided;
    } else if (isPaint) {
      price = Math.min(price, paintCap);
    } else {
      price = Math.min(price, defaultCap);
    }
  }

  if (isPaint && price > paintCap) {
    price = paintCap;
  }

  return roundMoney(price);
}

function regionalBlend(regional: RegionalPricing): number {
  return roundMoney(regional.materialMultiplier * 0.32 + regional.laborMultiplier * 0.68);
}

function isSqftUnit(rawUnit?: string): boolean {
  const lower = (rawUnit || '').trim().toLowerCase();
  return ['sf', 'sqft', 'sq ft', 'sq. ft', 'square feet', 'square foot', 'squares', 'square'].includes(lower);
}

/** Classify jobs that should be quoted per square foot (SF) vs lump-sum Unit. */
export function detectSqftBillingContext(
  description: string,
  suggestedQty = 1,
  rawUnit?: string
): SqftBillingContext | null {
  if (isSmallRepairScope(description)) return null;

  const text = description.toLowerCase();
  const wholeHome = detectWholeHomeInteriorPaint(description);
  if (wholeHome) {
    return {
      jobType: 'interior_paint_whole_home',
      sqft: wholeHome.floorSqft,
      ceilingFactor: wholeHome.ceilingFt / 8,
      coatFactor: wholeHome.coats === 1 ? 1 : wholeHome.coats === 2 ? 1.58 : 2.15,
    };
  }

  const sqftFromText = parseSqftFromDescription(description);
  const sqft =
    sqftFromText ||
    (isSqftUnit(rawUnit) && suggestedQty > 1 ? suggestedQty : null);

  if (!sqft || sqft < 50) return null;

  const ceilingFactor = parseCeilingFactor(description);
  const coatFactor = parseCoatFactor(description);

  if (/roof|shingle|re-?roof|tear[\s-]?off/i.test(text)) {
    return { jobType: 'roofing', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/exterior\s*paint|outside\s*paint|paint\s*exterior/i.test(text)) {
    return { jobType: 'exterior_paint', sqft, ceilingFactor, coatFactor };
  }
  if (/paint|painting|primer|coat/i.test(text)) {
    return { jobType: 'interior_paint', sqft, ceilingFactor, coatFactor };
  }
  if (/hardwood|engineered\s*wood/i.test(text)) {
    return { jobType: 'flooring_hardwood', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/tile|ceramic|porcelain/i.test(text)) {
    return { jobType: 'flooring_tile', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/carpet/i.test(text)) {
    return { jobType: 'flooring_carpet', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/laminate|lvp|vinyl\s*plank|floating\s*floor|floor/i.test(text)) {
    return { jobType: /laminate|lvp|vinyl/i.test(text) ? 'flooring_lvp' : 'flooring_general', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/drywall|sheetrock|hang|mud|tape/i.test(text)) {
    return { jobType: 'drywall', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/stucco/i.test(text)) {
    return { jobType: 'stucco', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/siding/i.test(text)) {
    return { jobType: 'siding', sqft, ceilingFactor: 1, coatFactor: 1 };
  }
  if (/insulation|insulate/i.test(text)) {
    return { jobType: 'insulation', sqft, ceilingFactor: 1, coatFactor: 1 };
  }

  if (isSqftUnit(rawUnit) || sqftFromText) {
    return { jobType: 'general_sqft', sqft, ceilingFactor: 1, coatFactor: 1 };
  }

  return null;
}

export function getMarketSqftUnitPrice(
  context: SqftBillingContext,
  regional: RegionalPricing
): number {
  const base = MID_MARKET_SQFT_RATES[context.jobType];
  const adjusted =
    context.jobType === 'interior_paint_whole_home' || context.jobType === 'interior_paint'
      ? base * context.ceilingFactor * context.coatFactor
      : context.jobType === 'exterior_paint'
        ? base * context.coatFactor
        : base;
  return roundMoney(adjusted * regionalBlend(regional));
}

/** @deprecated Use getMarketSqftUnitPrice */
export const getHighEndSqftUnitPrice = getMarketSqftUnitPrice;

/**
 * Normalize AI quote output: sqft-capable jobs → qty = sqft, unit = SF, mid-market $/sqft.
 * Everything else → qty = 1, unit = Unit, unitPrice = full job total (market-clamped when known).
 */
export function resolveQuoteLineStructure(
  description: string,
  regional: RegionalPricing,
  ai: {
    suggestedQty?: number;
    unit?: string;
    unitPrice?: number;
    total?: number;
  } = {}
): QuoteLineStructure {
  const sqftContext = detectSqftBillingContext(
    description,
    ai.suggestedQty,
    ai.unit
  );

  if (sqftContext) {
    const marketUnitPrice = getMarketSqftUnitPrice(sqftContext, regional);
    let aiUnitPrice = roundMoney(Number(ai.unitPrice) || 0);
    // If AI put full-job total in unitPrice (or total) with SF qty, coerce first
    aiUnitPrice = coercePerUnitPrice(aiUnitPrice, sqftContext.sqft, {
      marketUnitPrice,
      description,
    });
    const aiTotal = roundMoney(Number(ai.total) || 0);
    if (aiTotal > 0) {
      const totalAsPerUnit = coercePerUnitPrice(aiTotal, sqftContext.sqft, {
        marketUnitPrice,
        description,
      });
      // If ai.total looks like full job, derive per-SF from it only when near market
      if (aiTotal > marketUnitPrice * sqftContext.sqft * 0.5 && aiTotal < marketUnitPrice * sqftContext.sqft * 1.8) {
        aiUnitPrice = roundMoney(aiTotal / sqftContext.sqft);
      } else if (totalAsPerUnit > 0 && totalAsPerUnit < marketUnitPrice * 2) {
        // ignore absurd totals
      }
    }
    let unitPrice = marketUnitPrice;
    if (
      aiUnitPrice > 0 &&
      aiUnitPrice >= marketUnitPrice * 0.55 &&
      aiUnitPrice <= marketUnitPrice * 1.5
    ) {
      unitPrice = roundMoney(marketUnitPrice * 0.6 + aiUnitPrice * 0.4);
    }
    unitPrice = coercePerUnitPrice(unitPrice, sqftContext.sqft, {
      marketUnitPrice,
      description,
    });
    const suggestedQty = sqftContext.sqft;
    const total = roundMoney(unitPrice * suggestedQty);
    return {
      suggestedQty,
      unit: BILLING_SF,
      unitPrice,
      total,
      billingMode: 'sqft',
      sqftJobType: sqftContext.jobType,
    };
  }

  const aiQty = Math.max(1, Number(ai.suggestedQty) || 1);
  const aiUnitPrice = roundMoney(Number(ai.unitPrice) || 0);
  const aiTotal = roundMoney(
    Number(ai.total) > 0 ? Number(ai.total) : aiUnitPrice * aiQty
  );
  // Prefer full job total; if AI returned per-unit with qty>1, expand once
  let total = roundMoney(
    aiQty > 1 && aiUnitPrice > 0 && Math.abs(aiTotal - aiUnitPrice) < 0.02
      ? aiUnitPrice * aiQty
      : Math.max(aiTotal, aiUnitPrice)
  );
  let unitPrice = total;

  // Small repairs first (tight bands)
  const capped = capSmallRepairUnitPrice(description, regional, unitPrice, total);
  unitPrice = capped.unitPrice;
  total = capped.total;

  // Broader task market blend (toilet, faucet, fan, window, etc.)
  const market = blendWithTaskMarket(description, regional, total);
  if (market.band) {
    unitPrice = market.total;
    total = market.total;
  }

  return {
    suggestedQty: 1,
    unit: BILLING_UNIT,
    unitPrice,
    total,
    billingMode: 'unit',
  };
}

/** @deprecated Use resolveQuoteLineStructure */
export function resolveQuoteUnit(
  description: string,
  suggestedQty = 1,
  rawUnit?: string
): string {
  return resolveQuoteLineStructure(description, {
    label: '',
    city: '',
    state: '',
    zipCode: '',
    source: 'default',
    materialMultiplier: 1,
    laborMultiplier: 1,
    costTier: 'average',
  }, { suggestedQty, unit: rawUnit }).unit;
}