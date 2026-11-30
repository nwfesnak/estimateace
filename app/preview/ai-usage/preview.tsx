'use client';

import { AiCreditBar, AiLimitReachedDialog, AiUsageMeter, AiUsageWarningBanner, type AiUsageResponse } from '@/components/AiUsage';
import { AI_PACK_ORDER, AI_PACKS, allowanceReachedPayload, creditWallet } from '@/lib/ai-allowance';

const PERIOD_END = '2026-12-14T15:00:00.000Z';
const TRIAL_END = '2026-12-13T15:00:00.000Z';

function mock(used: number, opts: { tier?: 'paid' | 'trial'; bonus?: number } = {}): AiUsageResponse {
  const tier = opts.tier || 'paid';
  return {
    available: true,
    enforced: true,
    periodStart: tier === 'trial' ? '2026-11-13' : '2026-11-14',
    periodEnd: tier === 'trial' ? TRIAL_END : PERIOD_END,
    basis: 'billing',
    tier,
    trialEndsAt: tier === 'trial' ? TRIAL_END : null,
    wallet: creditWallet(used, opts.bonus || 0, tier),
    receptionist: tier === 'trial' ? null : { active: true, minutesUsed: 41, minutesCap: 100, minutesIncluded: 100, periodEnd: PERIOD_END },
    isCrew: false,
    packs: AI_PACK_ORDER.map((k) => ({
      key: k,
      short: AI_PACKS[k].short,
      priceDisplay: AI_PACKS[k].priceDisplay,
      requiresReceptionistAddon: Boolean(AI_PACKS[k].requiresReceptionistAddon),
      purchasable: Boolean(AI_PACKS[k].defaultPriceId),
    })),
  };
}

/** state: full | partial | warning | empty | limit | native | native-limit | trial | trial-limit */
export function AiUsagePreview({ state }: { state: string }) {
  const native = state.startsWith('native');
  const trial = state.startsWith('trial');
  const used =
    state === 'full' ? 0 : state === 'partial' ? 380 : state === 'warning' ? 840 : state === 'empty' || state.endsWith('limit') ? (trial ? 400 : 1000) : trial ? 150 : 380;
  const usage = mock(used, { tier: trial ? 'trial' : 'paid' });
  const noop = () => {};
  return (
    <div className="min-h-screen bg-[#f4f4f4]">
      <div className="sticky top-0 z-20 flex items-center justify-between border-b bg-white px-4 py-2 shadow-sm">
        <span className="truncate text-sm font-semibold text-[#1e293b]">Ace Roofing &amp; Remodeling</span>
        <div className="flex items-center gap-2">
          <AiCreditBar wallet={usage.wallet} onClick={noop} />
          <span className="rounded-md border px-3 py-1 text-sm">Log Out</span>
        </div>
      </div>
      <div className="p-4 sm:p-8">
        <div className="mx-auto max-w-4xl space-y-4">
          <div className="text-xs uppercase tracking-wide text-slate-500">
            Preview · mock data · {native ? 'store app (iOS / Android)' : 'web'} · {used} credits used
          </div>
          <AiUsageMeter usage={usage} nativeApp={native} onBuyPack={noop} />
        </div>
      </div>
      {state === 'warning' && <AiUsageWarningBanner wallet={usage.wallet} periodEnd={PERIOD_END} onOpenUsage={noop} onDismiss={noop} />}
      {(state === 'limit' || state === 'native-limit' || state === 'trial-limit') && (
        <AiLimitReachedDialog
          limit={allowanceReachedPayload({
            feature: 'photo_estimate',
            needed: 11,
            used: usage.wallet.used,
            limit: usage.wallet.limit,
            periodEnd: usage.periodEnd,
            tier: usage.tier,
            trialEndsAt: usage.trialEndsAt,
          })}
          nativeApp={native}
          onBuyMore={noop}
          onOpenUsage={noop}
          onClose={noop}
        />
      )}
    </div>
  );
}
