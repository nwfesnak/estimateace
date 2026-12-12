'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import LiveMaterialsBreakdown from '@/components/LiveMaterialsBreakdown';
import { LiveMaterialPricesSetting, LivePricesButtonHint } from '@/components/LiveMaterialPricesSetting';
import { applyLivePrices, laborLabelFor } from '@/lib/live-material-prices';
import { LIVE_PRICES_UNAVAILABLE_NOTE, LIVE_PRICING_EXPLAINER } from '@/lib/live-materials-shared';
import type { LockedQuote } from '@/lib/quote-formulas';
import { LIVE_QUOTE_CREDITS } from '@/lib/ai-allowance';

const CHECKED = '2026-12-11T21:30:00.000Z';
const REGION = { label: 'Charlotte, NC, 28202' };

const QUOTE: LockedQuote = {
  templateId: 'drywall_patch',
  suggestedQty: 320,
  unit: 'SF',
  unitPrice: 4.1,
  total: 1312,
  billingMode: 'sqft',
  materials: [
    { description: '1/2" drywall 4x8', qty: 10, unit: 'sheet', unitPrice: 14.38, total: 143.8 },
    { description: 'Interior latex paint (2 coats)', qty: 2, unit: 'gallon', unitPrice: 33.58, total: 67.16 },
    { description: 'Joint compound / texture material', qty: 1, unit: 'bucket', unitPrice: 18.2, total: 18.2 },
    { description: 'Screws, tape, sanding & supplies', qty: 1, unit: 'lot', unitPrice: 42, total: 42 },
  ],
  laborBreakdown: { description: 'Hang, tape, finish, prime and paint', hours: 12, rate: 86.74, total: 1040.84 },
  materialsCostTotal: 271.16,
  laborCostTotal: 1040.84,
  breakdown: 'Drywall repair',
  confidence: 'high',
  factsUsed: {},
};

const LIVE = applyLivePrices(
  QUOTE,
  [
    { index: 0, unitPrice: 15.98, store: 'Home Depot', url: 'https://www.homedepot.com/p/Sheetrock-1-2-in-x-4-ft-x-8-ft-Drywall/202530243', productName: 'Sheetrock 1/2 in. x 4 ft. x 8 ft.' },
    { index: 1, unitPrice: 36.98, store: "Lowe's", url: 'https://www.lowes.com/pd/Valspar-Signature-Eggshell-Interior-Paint-1-Gallon/1000', productName: 'Valspar Signature Eggshell 1 gal' },
  ],
  CHECKED
);

const LIVE_META = {
  status: 'partial' as const,
  checkedAt: CHECKED,
  liveCount: 2,
  searchedCount: 3,
  note: LIVE_PRICING_EXPLAINER,
  laborLabel: laborLabelFor(REGION, false),
  extraCreditsCharged: LIVE_QUOTE_CREDITS.searchExtra,
};
const FALLBACK_META = {
  status: 'fallback' as const,
  checkedAt: CHECKED,
  liveCount: 0,
  searchedCount: 3,
  reason: 'timeout' as const,
  note: LIVE_PRICES_UNAVAILABLE_NOTE,
  laborLabel: laborLabelFor(REGION, false),
  extraCreditsCharged: 0,
};

function PriceButton({ live }: { live: boolean }) {
  return (
    <div className="w-64 space-y-1 rounded border bg-white p-2" data-testid={live ? 'button-on' : 'button-off'}>
      <Button size="sm" variant="ghost" className="w-full text-xs flex items-center gap-1 justify-center bg-amber-100 hover:bg-amber-200">
        💰 AI Price Quote (Online Data)
      </Button>
      {live && <LivePricesButtonHint />}
    </div>
  );
}

export function LiveMaterialPricesPreview() {
  const [on, setOn] = useState(false);
  return (
    <main className="mx-auto max-w-3xl space-y-8 bg-white p-6 text-[#1e293b]">
      <section id="profile-toggle">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Profile → Company info (toggle)</h2>
        <LiveMaterialPricesSetting checked={on} onChange={setOn} />
        <LiveMaterialPricesSetting checked={true} onChange={() => {}} />
      </section>
      <section id="price-button" className="flex gap-6">
        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Button — setting OFF</h2>
          <PriceButton live={false} />
        </div>
        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Button — setting ON</h2>
          <PriceButton live={true} />
        </div>
      </section>
      <section id="editor-live" className="max-w-xl">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Editor breakdown — live quote (mock)</h2>
        <LiveMaterialsBreakdown meta={LIVE_META} materials={LIVE.materials} labor={LIVE.laborBreakdown} />
      </section>
      <section id="editor-fallback" className="max-w-xl">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Editor breakdown — search failed (fallback)</h2>
        <LiveMaterialsBreakdown meta={FALLBACK_META} materials={QUOTE.materials} labor={QUOTE.laborBreakdown} />
      </section>
    </main>
  );
}
