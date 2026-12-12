'use client';

/**
 * EDITOR-ONLY breakdown for AI Price Quote with live material prices.
 * Shows Materials (live online prices) with store badge, link and date checked, and
 * Labor (built-in regional pricing). Never render this on customer surfaces
 * (client page, PDF, email): those show item, qty and price only.
 */
import {
  LIVE_PRICES_UNAVAILABLE_NOTE,
  LIVE_PRICING_EXPLAINER,
  formatCheckedDate,
  pickMaterialSourceFields,
  type LiveMaterialsMeta,
} from '@/lib/live-materials-shared';

type Material = {
  description?: string;
  qty?: number;
  unit?: string;
  unitPrice?: number;
  total?: number;
  [key: string]: unknown;
};

type Labor = { description?: string; hours?: number; rate?: number; total?: number } | null | undefined;

const money = (n: unknown) => `$${(Number(n) || 0).toFixed(2)}`;

export default function LiveMaterialsBreakdown({
  meta,
  materials,
  labor,
}: {
  meta: LiveMaterialsMeta;
  materials: Material[];
  labor: Labor;
}) {
  const rows = (materials || []).filter((m) => String(m?.description || '').trim());
  const fallback = meta.status === 'fallback';
  const matTotal = rows.reduce((s, m) => s + (Number(m.total) || 0), 0);
  const checked = formatCheckedDate(meta.checkedAt);
  return (
    <div
      className="mt-1 rounded border border-amber-200 bg-amber-50/60 p-2 text-xs text-gray-800 leading-snug"
      data-testid="live-materials-breakdown"
    >
      <div className="font-semibold">
        Materials {fallback ? '(built-in pricing)' : '(live online prices)'}
        {!fallback && checked ? (
          <span className="ml-1 font-normal text-gray-500" data-testid="live-materials-checked">
            · checked {checked}
          </span>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <ul className="mt-0.5 space-y-1">
          {rows.map((m, i) => {
            const src = pickMaterialSourceFields(m);
            const isLive = src.priceSource === 'live' && src.url && src.store;
            return (
              <li key={i} className="flex flex-wrap items-baseline gap-x-1.5" data-testid="live-material-row">
                <span>
                  {m.description} — {Number(m.qty) || 0} {m.unit || ''} × {money(m.unitPrice)} ={' '}
                  <span className="font-medium">{money(m.total)}</span>
                </span>
                {isLive ? (
                  <>
                    <span
                      className={`rounded px-1 py-px text-[10px] font-semibold text-white ${
                        src.store === 'Home Depot' ? 'bg-orange-600' : 'bg-blue-700'
                      }`}
                      data-testid="live-material-store"
                    >
                      {src.store}
                    </span>
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#10b981] hover:underline"
                      title={src.productName || src.url}
                    >
                      View product
                    </a>
                  </>
                ) : (
                  <span className="rounded bg-gray-200 px-1 py-px text-[10px] text-gray-700">Built-in estimate</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="mt-0.5">Materials subtotal: {money(matTotal)}</div>

      {labor && (Number(labor.total) > 0 || Number(labor.hours) > 0) ? (
        <div className="mt-2" data-testid="live-materials-labor">
          <div className="font-semibold">Labor (built-in regional pricing)</div>
          <div>
            {labor.description || 'Labor'} — {Number(labor.hours) || 0} hrs × {money(labor.rate)}/hr ={' '}
            <span className="font-medium">{money(labor.total)}</span>
          </div>
          <div className="text-gray-500">{meta.laborLabel}</div>
        </div>
      ) : null}

      <p className="mt-2 text-[11px] text-gray-600" data-testid="live-materials-note">
        {fallback ? meta.note || LIVE_PRICES_UNAVAILABLE_NOTE : LIVE_PRICING_EXPLAINER}
      </p>
      <p className="text-[10px] text-gray-400">Store names and links show only to you, not on customer estimates.</p>
    </div>
  );
}
