'use client';

import { AiLimitReachedDialog, AiUsageMeter, AiUsageWarningBanner, type AiUsageResponse } from '@/components/AiUsage';
import { AI_FEATURE_ORDER, AI_PACK_ORDER, AI_PACKS, allowanceReachedPayload, featureUsage } from '@/lib/ai-allowance';

const PERIOD_END = '2026-12-14T15:00:00.000Z';
const USED: Record<string, number> = {
  text_quote: 22,
  photo_estimate: 16,
  photo_analyze: 4,
  line_rewrite: 9,
  receipt_scan: 10,
  job_render: 3,
  translation: 12,
  receptionist_message: 2,
};

const mock: AiUsageResponse = {
  available: true,
  enforced: true,
  periodStart: '2026-11-14',
  periodEnd: PERIOD_END,
  basis: 'billing',
  features: AI_FEATURE_ORDER.map((f) => featureUsage(f, USED[f] || 0, f === 'job_render' ? 25 : 0)),
  receptionist: { active: true, minutesUsed: 41, minutesCap: 100, minutesIncluded: 100, periodEnd: PERIOD_END },
  isCrew: false,
  packs: AI_PACK_ORDER.map((k) => ({
    key: k,
    short: AI_PACKS[k].short,
    priceDisplay: AI_PACKS[k].priceDisplay,
    requiresReceptionistAddon: Boolean(AI_PACKS[k].requiresReceptionistAddon),
  })),
};

const TRIAL_END = '2026-12-13T15:00:00.000Z';
const TRIAL_USED: Record<string, number> = {
  text_quote: 9,
  photo_estimate: 8,
  photo_analyze: 2,
  line_rewrite: 4,
  receipt_scan: 1,
  job_render: 3,
  translation: 6,
  receptionist_message: 0,
};
const trialMock: AiUsageResponse = {
  ...mock,
  periodStart: '2026-11-13',
  periodEnd: TRIAL_END,
  tier: 'trial',
  trialEndsAt: TRIAL_END,
  features: AI_FEATURE_ORDER.map((f) => featureUsage(f, TRIAL_USED[f] || 0, 0, 'trial')),
  receptionist: null,
};

export function AiUsagePreview({ state }: { state: string }) {
  const native = state === 'native' || state === 'native-meter' || state === 'trial-native';
  const trial = state.startsWith('trial');
  const noop = () => {};
  return (
    <div className="min-h-screen bg-[#f4f4f4] p-4 sm:p-8">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="text-xs uppercase tracking-wide text-slate-500">
          Preview · mock data · {native ? 'store app (iOS / Android)' : 'web'}
        </div>
        <AiUsageMeter usage={trial ? trialMock : mock} nativeApp={native} onBuyPack={noop} />
      </div>
      {state === 'warning' && (
        <AiUsageWarningBanner feature={featureUsage('photo_estimate', 16)} periodEnd={PERIOD_END} onOpenUsage={noop} onDismiss={noop} />
      )}
      {(state === 'trial-limit' || state === 'trial-native') && (
        <AiLimitReachedDialog
          limit={allowanceReachedPayload({
            feature: 'photo_estimate',
            used: 8,
            limit: 8,
            periodEnd: TRIAL_END,
            tier: 'trial',
            trialEndsAt: TRIAL_END,
          })}
          nativeApp={native}
          onBuyMore={noop}
          onOpenUsage={noop}
          onClose={noop}
        />
      )}
      {(state === 'limit' || state === 'native') && (
        <AiLimitReachedDialog
          limit={allowanceReachedPayload({ feature: 'photo_estimate', used: 20, limit: 20, periodEnd: PERIOD_END })}
          nativeApp={native}
          onBuyMore={noop}
          onOpenUsage={noop}
          onClose={noop}
        />
      )}
    </div>
  );
}
