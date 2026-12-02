/**
 * Company Profile → "Line item columns on client documents".
 *
 * Lets a contractor choose which line-item columns clients see (Qty, Unit price,
 * Unit/area, Line total) on the client approve/pay page, the PDF/print view and the
 * estimate email. Display only: subtotals, tax, deposit and totals math never read
 * this setting, and the contractor's own editor always shows everything.
 *
 * Storage: a single JSON object `lineItemColumns` inside the existing profile JSON
 * (company SETTINGS row + each estimate's own `profile` snapshot, #107/#108 pattern).
 * No database column / migration. A missing or invalid value means "standard" =
 * exactly what every surface did before this setting existed.
 *
 * "standard" is intentionally per-surface because today's surfaces differ:
 *  - PDF / print view: Qty, SF/Unit, SF/Unit Price and Total columns
 *  - client approve page and email: description + line total only
 */

export type LineItemColumnPreset = 'standard' | 'price_only' | 'price_per_unit' | 'custom';
export type LineItemSurface = 'pdf' | 'client' | 'email';

export type LineItemColumnFlags = {
  qty: boolean;
  unit: boolean;
  unitPrice: boolean;
  total: boolean;
};

export type LineItemColumns = LineItemColumnFlags & { preset: LineItemColumnPreset };

export const LINE_ITEM_COLUMN_PRESETS: readonly LineItemColumnPreset[] = [
  'standard',
  'price_only',
  'price_per_unit',
  'custom',
];

const PRESET_FLAGS: Record<Exclude<LineItemColumnPreset, 'custom'>, LineItemColumnFlags> = {
  standard: { qty: true, unit: true, unitPrice: true, total: true },
  price_only: { qty: false, unit: false, unitPrice: false, total: true },
  price_per_unit: { qty: true, unit: true, unitPrice: true, total: true },
};

export const DEFAULT_LINE_ITEM_COLUMNS: LineItemColumns = {
  preset: 'standard',
  ...PRESET_FLAGS.standard,
};

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}

/** Normalize anything stored/received into a complete, valid LineItemColumns. */
export function normalizeLineItemColumns(raw: unknown): LineItemColumns {
  const obj = asObj(raw);
  if (!obj) return { ...DEFAULT_LINE_ITEM_COLUMNS };
  const preset = obj.preset;
  if (preset === 'standard' || preset === 'price_only' || preset === 'price_per_unit') {
    return { preset, ...PRESET_FLAGS[preset] };
  }
  if (preset === 'custom') {
    return {
      preset: 'custom',
      qty: obj.qty === true,
      unit: obj.unit === true,
      unitPrice: obj.unitPrice === true,
      total: obj.total === true,
    };
  }
  return { ...DEFAULT_LINE_ITEM_COLUMNS };
}

/** True when this document's own profile JSON carries a usable setting. */
export function hasLineItemColumns(raw: unknown): boolean {
  const obj = asObj(raw);
  if (!obj) return false;
  return (
    obj.preset === 'standard' ||
    obj.preset === 'price_only' ||
    obj.preset === 'price_per_unit' ||
    obj.preset === 'custom'
  );
}

/**
 * Document profile wins; legacy documents without the field fall back to the company
 * profile, then to "standard" (today's behavior).
 */
export function resolveLineItemColumns(
  docProfileRaw?: unknown,
  globalProfileRaw?: unknown
): LineItemColumns {
  const doc = asObj(docProfileRaw)?.lineItemColumns;
  if (hasLineItemColumns(doc)) return normalizeLineItemColumns(doc);
  const glob = asObj(globalProfileRaw)?.lineItemColumns;
  if (hasLineItemColumns(glob)) return normalizeLineItemColumns(glob);
  return { ...DEFAULT_LINE_ITEM_COLUMNS };
}

/** Columns a given client-facing surface actually renders. */
export function effectiveLineItemColumns(
  raw: unknown,
  surface: LineItemSurface
): LineItemColumnFlags {
  const cols = normalizeLineItemColumns(raw);
  if (cols.preset === 'standard') {
    // Today's behavior: PDF shows the full table; client page and email show total only.
    return surface === 'pdf'
      ? { ...PRESET_FLAGS.standard }
      : { qty: false, unit: false, unitPrice: false, total: true };
  }
  return { qty: cols.qty, unit: cols.unit, unitPrice: cols.unitPrice, total: cols.total };
}

/** Pick the preset that matches a set of checkbox values (or "custom"). */
export function columnsFromFlags(flags: LineItemColumnFlags): LineItemColumns {
  const same = (a: LineItemColumnFlags, b: LineItemColumnFlags) =>
    a.qty === b.qty && a.unit === b.unit && a.unitPrice === b.unitPrice && a.total === b.total;
  if (same(flags, PRESET_FLAGS.price_only)) return { preset: 'price_only', ...PRESET_FLAGS.price_only };
  if (same(flags, PRESET_FLAGS.price_per_unit)) {
    return { preset: 'price_per_unit', ...PRESET_FLAGS.price_per_unit };
  }
  return {
    preset: 'custom',
    qty: !!flags.qty,
    unit: !!flags.unit,
    unitPrice: !!flags.unitPrice,
    total: !!flags.total,
  };
}

export function columnsForPreset(
  preset: LineItemColumnPreset,
  currentCustom?: LineItemColumnFlags
): LineItemColumns {
  if (preset === 'custom') {
    const c = currentCustom || PRESET_FLAGS.price_per_unit;
    return { preset: 'custom', qty: !!c.qty, unit: !!c.unit, unitPrice: !!c.unitPrice, total: !!c.total };
  }
  return { preset, ...PRESET_FLAGS[preset] };
}

export function lineItemColumnsEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeLineItemColumns(a)) === JSON.stringify(normalizeLineItemColumns(b));
}

function cleanQty(qty: unknown): string {
  const n = Number(qty);
  if (!Number.isFinite(n)) return '';
  return String(Math.round(n * 1000) / 1000);
}

/** Units that mean "one each / a lump sum", not a measured area or length. */
const EACH_TYPE_UNITS = new Set([
  '',
  'ea',
  'e.a',
  'each',
  'eaches',
  'pc',
  'pcs',
  'piece',
  'pieces',
  'unit',
  'units',
  'item',
  'items',
  'ls',
  'lump',
  'lumpsum',
  'lump-sum',
  'lump sum',
  'job',
  'jobs',
]);

function normalizeUnitKey(unit: unknown): string {
  return String(unit ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\.+$/, '');
}

/**
 * Qty-1 lump-sum "each" line: quantity is 1 and the unit is empty or an each-type
 * unit (ea, each, pc, item, job, lump, …). "1 SF" or "1 hr" is not a lump sum.
 */
export function isLumpSumEachLine(item: { qty?: unknown; unit?: unknown }): boolean {
  const qty = Number(item.qty);
  if (!Number.isFinite(qty) || Math.round(qty * 1000) / 1000 !== 1) return false;
  return EACH_TYPE_UNITS.has(normalizeUnitKey(item.unit));
}

/**
 * In Price per unit and Custom, qty-1 lump-sum lines should not show qty / unit /
 * unit price (client page and email skip the detail line; the PDF keeps those
 * columns but leaves the cells blank and still shows the line total). Standard
 * is unchanged so existing PDFs keep printing 1 / ea / unit price.
 */
export function omitLumpSumUnitBreakdown(
  item: { qty?: unknown; unit?: unknown },
  preset: LineItemColumnPreset
): boolean {
  return (preset === 'price_per_unit' || preset === 'custom') && isLumpSumEachLine(item);
}

/**
 * Compact one-line detail shown under the description on narrow client surfaces
 * (client page, email): e.g. "120 SF × $4.50/SF", "120 SF", "$4.50/SF".
 * Returns '' when no detail column is on, there is nothing to show, or this is a
 * qty-1 lump-sum each line (those show description + total only).
 * Price is skipped when it is missing/zero so a measured line never reads "× $0.00".
 */
export function lineItemDetailText(
  item: { qty?: unknown; unit?: unknown; price?: unknown },
  flags: LineItemColumnFlags,
  formatMoney: (n: number) => string
): string {
  if (isLumpSumEachLine(item) && (flags.qty || flags.unit || flags.unitPrice)) return '';
  const unit = flags.unit ? String(item.unit ?? '').trim().slice(0, 40) : '';
  const qtyText = flags.qty ? cleanQty(item.qty) : '';
  const priceNum = Number(item.price);
  const priceText =
    flags.unitPrice && Number.isFinite(priceNum) && priceNum > 0 ? formatMoney(priceNum) : '';
  const qtyPart = qtyText ? `${qtyText}${unit ? ` ${unit}` : ''}` : unit;
  const pricePart = priceText ? `${priceText}${unit ? `/${unit}` : ''}` : '';
  if (qtyText && pricePart) return `${qtyPart} × ${pricePart}`;
  if (qtyText && !unit) return `Qty ${qtyText}`;
  if (qtyText) return qtyPart;
  return pricePart || unit;
}
