'use client';

import { useEffect, useRef, useState } from 'react';
import {
  columnsFromFlags,
  type LineItemColumnFlags,
  type LineItemColumns,
} from '@/lib/line-item-columns';

const TOGGLES: Array<{ key: keyof LineItemColumnFlags; label: string; help: string }> = [
  { key: 'qty', label: 'Qty', help: 'Quantity for each line' },
  { key: 'unit', label: 'Unit (SF, LF, ea…)', help: 'Square feet, linear feet, etc.' },
  { key: 'unitPrice', label: 'Unit price', help: 'Price per SF / per unit' },
];

/**
 * "Columns" button above the line items in the estimate/invoice editor.
 * Turns Qty / Unit / Unit price on or off for THIS estimate (the line total always shows).
 * Display only: line totals and the grand total are never recomputed by these toggles.
 */
export function LineItemColumnsQuickControl({
  value,
  onChange,
  onOpenSettings,
  disabled = false,
}: {
  value: LineItemColumns;
  onChange: (next: LineItemColumns) => void;
  onOpenSettings?: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const flags: LineItemColumnFlags = {
    qty: value.qty,
    unit: value.unit,
    unitPrice: value.unitPrice,
    total: true,
  };
  const onCount = TOGGLES.filter((t) => flags[t.key]).length;
  const summary = onCount === 0 ? 'Total only' : onCount === TOGGLES.length ? 'All columns' : `${onCount} extra`;

  const setFlag = (key: keyof LineItemColumnFlags, checked: boolean) => {
    const next = columnsFromFlags({ ...flags, [key]: checked, total: true });
    // Existing accounts on "Standard" show every column, same as "Price per unit" minus the
    // lump-sum rule; keep "Standard" when they end up with every column on again.
    if (value.preset === 'standard' && next.preset === 'price_per_unit') {
      onChange({ ...next, preset: 'standard' });
      return;
    }
    onChange(next);
  };

  return (
    <div ref={rootRef} className="relative inline-block" data-testid="line-item-columns-quick">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="line-item-columns-quick-button"
        className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
      >
        <span aria-hidden>▦</span>
        Columns
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{summary}</span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Line item columns for this estimate"
          data-testid="line-item-columns-quick-panel"
          className="absolute right-0 z-40 mt-2 w-[min(20rem,calc(100vw-2rem))] max-sm:fixed max-sm:left-4 max-sm:right-4 max-sm:top-24 max-sm:mt-0 max-sm:w-auto rounded-xl border border-slate-200 bg-white p-3 shadow-lg"
        >
          <p className="text-sm font-semibold text-slate-900">Line item columns (this estimate)</p>
          <p className="mt-0.5 text-xs text-gray-500">
            Description and Total always show. Turn on Qty, Unit (SF, LF…) or Unit price to use them.
            Totals don&apos;t change.
          </p>
          <div className="mt-3 space-y-2">
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <span>Total</span>
              <span className="text-xs text-gray-500">Always on</span>
            </div>
            {TOGGLES.map((t) => (
              <label
                key={t.key}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm"
              >
                <span>
                  {t.label}
                  <span className="block text-xs text-gray-500">{t.help}</span>
                </span>
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[#10b981]"
                  checked={flags[t.key]}
                  onChange={(e) => setFlag(t.key, e.target.checked)}
                  data-testid={`line-item-columns-quick-${t.key}`}
                />
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {onOpenSettings ? (
              <button
                type="button"
                className="text-xs font-semibold text-emerald-700 underline underline-offset-2"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                data-testid="line-item-columns-quick-settings"
              >
                Default for new estimates →
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              className="rounded-md bg-[#1e293b] px-3 py-1.5 text-xs font-semibold text-white"
              onClick={() => setOpen(false)}
            >
              Done
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default LineItemColumnsQuickControl;
