'use client';

import {
  columnsForPreset,
  columnsFromFlags,
  effectiveLineItemColumns,
  lineItemDetailText,
  normalizeLineItemColumns,
  type LineItemColumnFlags,
  type LineItemColumnPreset,
  type LineItemColumns,
} from '@/lib/line-item-columns';

const PRESET_OPTIONS: Array<{ id: LineItemColumnPreset; title: string; help: string }> = [
  {
    id: 'standard',
    title: 'Standard',
    help: 'The PDF shows every column; the client page and email show each line’s total. Default for accounts created before Dec 4, 2026.',
  },
  {
    id: 'price_only',
    title: 'Total only',
    help: 'Each line shows its description and total. No quantity, unit (SF, LF…) or unit price. Default for new accounts.',
  },
  {
    id: 'price_per_unit',
    title: 'Price per unit',
    help: 'Clients see quantity, unit (e.g. SF), unit price (e.g. $4.50/SF) and the line total.',
  },
  {
    id: 'custom',
    title: 'Custom',
    help: 'Pick exactly which columns clients see.',
  },
];

const CHECKS: Array<{ key: keyof LineItemColumnFlags; label: string }> = [
  { key: 'qty', label: 'Qty' },
  { key: 'unit', label: 'Unit / area (SF, LF, ea…)' },
  { key: 'unitPrice', label: 'Unit price (per SF, per unit…)' },
  { key: 'total', label: 'Line total' },
];

const SAMPLE = { description: 'Install deck boards', qty: 120, unit: 'SF', price: 4.5, total: 540 };
const fmt = (n: number) => `$${n.toFixed(2)}`;

/**
 * Company Profile setting: which line-item columns clients see on the client page,
 * PDF/print view and estimate email. Display only — totals math is never affected.
 */
export function LineItemColumnsSetting({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: LineItemColumns) => void;
}) {
  const cols = normalizeLineItemColumns(value);
  const flags: LineItemColumnFlags = {
    qty: cols.qty,
    unit: cols.unit,
    unitPrice: cols.unitPrice,
    total: cols.total,
  };
  const clientFlags = effectiveLineItemColumns(cols, 'client');
  const detail = lineItemDetailText(SAMPLE, clientFlags, fmt);

  return (
    <div className="border rounded-xl p-4 space-y-3 bg-gray-50" data-testid="line-item-columns-card">
      <div>
        <p className="font-semibold">Line item columns</p>
        <p className="text-xs text-gray-500" data-testid="line-item-columns-default-note">
          New accounts start with <strong>Total only</strong>. Turn on Qty, Unit (SF, LF…) or Unit price here to
          use them on new estimates.
        </p>
        <p className="text-sm text-gray-500">
          Choose what shows next to each description on the client estimate page, the PDF / print view, and the
          estimate email. Totals, tax and deposit are never affected — and the line-item editor follows the same columns for this estimate.
        </p>
      </div>

      <div className="space-y-2" role="radiogroup" aria-label="Line item columns preset">
        {PRESET_OPTIONS.map((opt) => (
          <label
            key={opt.id}
            className="flex items-start gap-3 cursor-pointer rounded-lg border border-slate-200 bg-white p-3"
          >
            <input
              type="radio"
              name="lineItemColumnsPreset"
              className="mt-1 accent-[#10b981]"
              checked={cols.preset === opt.id}
              onChange={() => onChange(columnsForPreset(opt.id, flags))}
              data-testid={`line-item-columns-${opt.id}`}
            />
            <span className="text-sm text-slate-800">
              <strong>{opt.title}</strong>
              <span className="block text-xs text-gray-500 mt-0.5">{opt.help}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {CHECKS.map((c) => (
          <label
            key={c.key}
            className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm cursor-pointer"
          >
            <input
              type="checkbox"
              className="h-4 w-4 accent-[#10b981]"
              checked={flags[c.key]}
              onChange={(e) => onChange(columnsFromFlags({ ...flags, [c.key]: e.target.checked }))}
              data-testid={`line-item-columns-check-${c.key}`}
            />
            {c.label}
          </label>
        ))}
      </div>

      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3" data-testid="line-item-columns-preview">
        <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">How a client sees a line</p>
        <div className="flex items-start justify-between gap-3 text-sm">
          <div className="min-w-0">
            <div className="text-slate-800">{SAMPLE.description}</div>
            {detail ? <div className="text-xs text-slate-500">{detail}</div> : null}
          </div>
          {clientFlags.total ? <div className="whitespace-nowrap">{fmt(SAMPLE.total)}</div> : null}
        </div>
      </div>
    </div>
  );
}

export default LineItemColumnsSetting;
