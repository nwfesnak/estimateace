'use client';

/**
 * Monthly AI allowance UI (lib/ai-allowance.ts):
 *  - AiUsageMeter / AiUsageCard   Profile → Billing "AI usage this month"
 *  - AiUsageWarningBanner         in-app notice at 80% (once per feature per period)
 *  - AiLimitReachedDialog         friendly screen when a feature is used up
 *  - AiAllowanceWatcher           watches the AI API responses and shows the two above
 *
 * Store apps (iOS / Android): no prices and no buy buttons (Apple 3.1.1 / Google Play
 * payments policy) — they show "Manage on the web" text instead.
 */
import * as React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useIsNativeApp } from '@/lib/native-app';
import {
  AI_ALLOWANCE_REACHED,
  AI_ALLOWANCES,
  AI_PACKS,
  formatResetDate,
  isAiFeature,
  isMeteredApiPath,
  WARN_PERCENT,
  type AiPackKey,
  type AllowanceReachedPayload,
  type FeatureUsage,
} from '@/lib/ai-allowance';

export type AiUsageResponse = {
  available: boolean;
  enforced: boolean;
  periodStart: string;
  periodEnd: string;
  basis: 'billing' | 'anniversary' | 'calendar';
  /** 'trial' = free trial not paid yet (smaller allowance). */
  tier?: 'paid' | 'trial';
  trialEndsAt?: string | null;
  features: FeatureUsage[];
  receptionist: { active: boolean; minutesUsed: number; minutesCap: number; minutesIncluded: number; periodEnd: string } | null;
  isCrew?: boolean;
  packs: Array<{ key: AiPackKey; short: string; priceDisplay: string; requiresReceptionistAddon: boolean }>;
};

/** Top-up packs can be bought from the web app (Phase 2 wires Stripe Checkout). */
export const AI_PACK_PURCHASE_ENABLED = false;

export const MANAGE_ON_WEB_TEXT =
  'Top-up packs are managed in your EstimateAce account on the web at estimateace.com.';

function Bar({ percent, level }: { percent: number; level: number }) {
  const color = level >= 100 ? 'bg-red-500' : level >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="h-2 w-full rounded-full bg-slate-200" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-2 rounded-full ${color}`} style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

function ManageOnWeb() {
  return (
    <div className="rounded-lg border bg-slate-50 p-3 text-sm text-slate-700" data-testid="ai-manage-on-web">
      <div className="font-semibold text-slate-900">Manage on the web</div>
      {MANAGE_ON_WEB_TEXT}
    </div>
  );
}

/** Presentational meter (no fetching) — used by the card and the preview harness. */
export function AiUsageMeter({
  usage,
  nativeApp,
  busyPack,
  onBuyPack,
}: {
  usage: AiUsageResponse;
  nativeApp: boolean;
  busyPack?: AiPackKey | null;
  onBuyPack?: (key: AiPackKey) => void;
}) {
  const reset = formatResetDate(usage.periodEnd);
  const trial = usage.tier === 'trial';
  const trialEnd = usage.trialEndsAt ? formatResetDate(usage.trialEndsAt) : '';
  const canBuy = AI_PACK_PURCHASE_ENABLED && !nativeApp && !usage.isCrew && Boolean(onBuyPack);
  const packs = usage.packs.filter((p) => !p.requiresReceptionistAddon || usage.receptionist?.active);
  return (
    <Card className="border-emerald-200" data-testid="ai-usage-card">
      <CardContent className="p-6 space-y-4">
        <div>
          <h3 className="font-semibold text-lg text-[#1e293b]">🤖 AI usage this month</h3>
          <p className="text-sm text-gray-600">
            {trial ? 'Your free trial includes a smaller monthly AI allowance' : 'Your plan includes a monthly AI allowance'}
            {reset ? `. It resets on ${reset}` : ''}
            {usage.basis === 'billing' ? ' (your billing date)' : usage.basis === 'anniversary' ? ' (your signup date)' : ''}. You&apos;ll see a heads-up at {WARN_PERCENT}%.
          </p>
          {trial && (
            <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 p-2 text-sm text-sky-950" data-testid="ai-usage-trial-note">
              Full allowances start when your paid plan begins{trialEnd ? ` on ${trialEnd}` : ''}.
            </p>
          )}
        </div>
        {!usage.available && (
          <p className="text-sm text-slate-500">Usage numbers will appear here after your first AI request this month.</p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
          {usage.features.map((f) => (
            <div key={f.feature} className="space-y-1" data-testid={`ai-usage-${f.feature}`}>
              <div className="flex justify-between text-sm">
                <span className="font-medium">{f.label}</span>
                <span className={f.level >= 100 ? 'text-red-600 font-semibold' : f.level >= 80 ? 'text-amber-700 font-semibold' : 'text-slate-700'}>
                  {f.used} / {f.limit}
                  {f.bonus > 0 ? <span className="text-xs text-slate-500"> (incl. +{f.bonus} pack)</span> : null}
                </span>
              </div>
              <Bar percent={f.percent} level={f.level} />
            </div>
          ))}
          {usage.receptionist?.active && (
            <div className="space-y-1" data-testid="ai-usage-receptionist-minutes">
              <div className="flex justify-between text-sm">
                <span className="font-medium">AI Phone Receptionist minutes</span>
                <span className="text-slate-700">
                  {usage.receptionist.minutesUsed} / {usage.receptionist.minutesCap}
                </span>
              </div>
              <Bar
                percent={Math.round((usage.receptionist.minutesUsed / Math.max(1, usage.receptionist.minutesCap)) * 100)}
                level={
                  usage.receptionist.minutesUsed >= usage.receptionist.minutesCap
                    ? 100
                    : usage.receptionist.minutesUsed / Math.max(1, usage.receptionist.minutesCap) >= 0.8
                      ? 80
                      : 0
                }
              />
            </div>
          )}
        </div>

        <div className="border-t pt-4 space-y-2">
          <div className="font-semibold text-sm text-[#1e293b]">Need more this month?</div>
          {nativeApp ? (
            <ManageOnWeb />
          ) : usage.isCrew ? (
            <p className="text-sm text-slate-600">Ask your account owner to add a top-up pack.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {packs.map((p) => (
                  <div key={p.key} className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                    <div>
                      <div className="font-medium">{p.short}</div>
                      <div className="text-xs text-slate-500">{p.priceDisplay} one-time · this month only</div>
                    </div>
                    {canBuy ? (
                      <Button
                        size="sm"
                        className="bg-[#10b981] hover:bg-[#059669] text-white"
                        disabled={Boolean(busyPack)}
                        onClick={() => onBuyPack?.(p.key)}
                        data-testid={`ai-buy-${p.key}`}
                      >
                        {busyPack === p.key ? 'Opening…' : 'Buy'}
                      </Button>
                    ) : (
                      <span className="text-xs text-slate-500">Coming soon</span>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                Packs are one-time charges (no subscription) and add to this month&apos;s allowance only. Buying a
                pack during your free trial does not end it.
              </p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

async function fetchUsage(getAccessToken: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): Promise<AiUsageResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetchImpl('/api/ai-usage', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const json = await res.json().catch(() => null);
  return res.ok && json ? (json as AiUsageResponse) : null;
}

/** Billing card: loads /api/ai-usage and renders the meter. */
export function AiUsageCard({
  getAccessToken,
  onBuyPack,
  busyPack,
}: {
  getAccessToken: () => Promise<string | null>;
  onBuyPack?: (key: AiPackKey) => void;
  busyPack?: AiPackKey | null;
}) {
  const nativeApp = useIsNativeApp();
  const [usage, setUsage] = React.useState<AiUsageResponse | null>(null);
  const tokenRef = React.useRef(getAccessToken);
  React.useEffect(() => {
    tokenRef.current = getAccessToken;
  });
  React.useEffect(() => {
    let alive = true;
    void fetchUsage(() => tokenRef.current())
      .then((u) => {
        if (alive && u) setUsage(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!usage || !usage.enforced) return null;
  return <AiUsageMeter usage={usage} nativeApp={nativeApp} onBuyPack={onBuyPack} busyPack={busyPack} />;
}

/** 80% heads-up (fixed at the bottom of the screen). */
export function AiUsageWarningBanner({
  feature,
  periodEnd,
  onOpenUsage,
  onDismiss,
}: {
  feature: FeatureUsage;
  periodEnd: string;
  onOpenUsage: () => void;
  onDismiss: () => void;
}) {
  const unit = AI_ALLOWANCES[feature.feature].unit;
  const reset = formatResetDate(periodEnd);
  return (
    <div
      role="status"
      data-testid="ai-usage-warning"
      className="fixed inset-x-3 bottom-20 z-[60] mx-auto max-w-lg rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-lg sm:bottom-6"
    >
      <div className="font-semibold">Heads up: {feature.percent}% of this month&apos;s {feature.label.toLowerCase()} used</div>
      <p className="text-sm mt-1">
        You&apos;ve used {feature.used} of {feature.limit} {unit}
        {reset ? `. Your allowance resets on ${reset}.` : '.'}
      </p>
      <div className="mt-3 flex gap-2">
        <Button size="sm" className="bg-amber-600 hover:bg-amber-700 text-white" onClick={onOpenUsage}>
          See usage
        </Button>
        <Button size="sm" variant="outline" onClick={onDismiss}>
          Got it
        </Button>
      </div>
    </div>
  );
}

/** Friendly "limit reached" screen with Buy more (web) or Manage on the web (store apps). */
export function AiLimitReachedDialog({
  limit,
  nativeApp,
  busy,
  onBuyMore,
  onOpenUsage,
  onClose,
}: {
  limit: AllowanceReachedPayload;
  nativeApp: boolean;
  busy?: boolean;
  onBuyMore: (packKey: AiPackKey | null) => void;
  onOpenUsage: () => void;
  onClose: () => void;
}) {
  const feature = isAiFeature(limit.feature) ? limit.feature : null;
  const unit = feature ? AI_ALLOWANCES[feature].unit : 'uses';
  const reset = formatResetDate(limit.resetsAt);
  const pack = limit.packKey ? AI_PACKS[limit.packKey] : null;
  const trial = limit.tier === 'trial';
  const trialEnd = limit.trialEndsAt ? formatResetDate(limit.trialEndsAt) : '';
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" data-testid="ai-limit-dialog">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4">
        <div className="text-4xl" aria-hidden>
          🚧
        </div>
        <h2 className="text-xl font-semibold text-[#1e293b]">You&apos;ve used this month&apos;s {limit.label.toLowerCase()}</h2>
        <p className="text-sm text-slate-700">
          {trial ? 'Your free trial includes' : 'Your plan includes'} {limit.limit} {unit} a month and you&apos;ve used all of them.{' '}
          {reset ? (
            <>
              They reset on <strong>{reset}</strong>.
            </>
          ) : (
            'They reset next month.'
          )}{' '}
          Everything else in EstimateAce keeps working.
        </p>
        {trial && limit.paidIncluded > 0 && (
          <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950" data-testid="ai-limit-trial-note">
            Free trials have a smaller AI allowance. When your paid plan starts{trialEnd ? <> on <strong>{trialEnd}</strong></> : null}, you get{' '}
            <strong>
              {limit.paidIncluded} {unit}
            </strong>{' '}
            a month.
          </p>
        )}
        {nativeApp ? (
          <ManageOnWeb />
        ) : pack ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
            Need more now? Add <strong>{pack.short}</strong> for <strong>{pack.priceDisplay}</strong> (one-time, this month only{trial ? ', and your free trial keeps going' : ''}).
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1">
          {!nativeApp && (
            <Button
              className="bg-[#10b981] hover:bg-[#059669] text-white"
              disabled={busy}
              onClick={() => onBuyMore(limit.packKey)}
              data-testid="ai-limit-buy-more"
            >
              {busy ? 'Opening…' : 'Buy more'}
            </Button>
          )}
          <Button variant="outline" onClick={onOpenUsage}>
            See usage
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {nativeApp ? 'OK' : 'Not now'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function requestInfo(input: RequestInfo | URL, init?: RequestInit): { url: URL | null; method: string } {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const method = String(init?.method || (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET')).toUpperCase();
    return { url: new URL(raw, window.location.href), method };
  } catch {
    return { url: null, method: 'GET' };
  }
}

function warnKey(periodStart: string, f: FeatureUsage): string {
  return `ea_ai_warn_${periodStart}_${f.feature}_${f.level}`;
}

/**
 * Mount once in the signed-in app. Watches the metered AI API calls:
 *  - 402 { code: 'ai_allowance_reached' } → limit screen
 *  - successful call → refresh usage (debounced) and show the 80% heads-up once
 */
export function AiAllowanceWatcher({
  getAccessToken,
  onOpenUsage,
  onBuyPack,
}: {
  getAccessToken: () => Promise<string | null>;
  onOpenUsage: () => void;
  /** Phase 2: start Checkout for a pack. Without it "Buy more" opens the usage card. */
  onBuyPack?: (key: AiPackKey) => Promise<void> | void;
}) {
  const nativeApp = useIsNativeApp();
  const [limit, setLimit] = React.useState<AllowanceReachedPayload | null>(null);
  const [warning, setWarning] = React.useState<{ feature: FeatureUsage; periodEnd: string; key: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const tokenRef = React.useRef(getAccessToken);
  React.useEffect(() => {
    tokenRef.current = getAccessToken;
  });

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const original = window.fetch;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const checkUsage = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchUsage(() => tokenRef.current(), original.bind(window))
          .then((u) => {
            if (!u || !u.enforced) return;
            const crossed = u.features
              .filter((f) => f.level >= 80 && f.percent >= WARN_PERCENT)
              .sort((a, b) => b.percent - a.percent);
            for (const f of crossed) {
              const key = warnKey(u.periodStart, f);
              let seen = false;
              try {
                seen = Boolean(localStorage.getItem(key));
              } catch {
                /* ignore */
              }
              if (!seen) {
                setWarning({ feature: f, periodEnd: u.periodEnd, key });
                return;
              }
            }
          })
          .catch(() => {});
      }, 1200);
    };

    const patched: typeof fetch = async (input, init) => {
      const res = await original.call(window, input as RequestInfo, init);
      try {
        const { url, method } = requestInfo(input as RequestInfo | URL, init);
        if (url && url.origin === window.location.origin && method === 'POST' && isMeteredApiPath(url.pathname)) {
          if (res.status === 402) {
            void res
              .clone()
              .json()
              .then((j) => {
                if (j && j.code === AI_ALLOWANCE_REACHED) setLimit(j as AllowanceReachedPayload);
              })
              .catch(() => {});
          } else if (res.ok) {
            checkUsage();
          }
        }
      } catch {
        /* never break the app's fetch */
      }
      return res;
    };
    window.fetch = patched;
    return () => {
      if (timer) clearTimeout(timer);
      if (window.fetch === patched) window.fetch = original;
    };
  }, []);

  const dismissWarning = () => {
    if (warning) {
      try {
        localStorage.setItem(warning.key, '1');
      } catch {
        /* ignore */
      }
    }
    setWarning(null);
  };

  return (
    <>
      {warning && !limit && (
        <AiUsageWarningBanner
          feature={warning.feature}
          periodEnd={warning.periodEnd}
          onDismiss={dismissWarning}
          onOpenUsage={() => {
            dismissWarning();
            onOpenUsage();
          }}
        />
      )}
      {limit && (
        <AiLimitReachedDialog
          limit={limit}
          nativeApp={nativeApp}
          busy={busy}
          onClose={() => setLimit(null)}
          onOpenUsage={() => {
            setLimit(null);
            onOpenUsage();
          }}
          onBuyMore={async (packKey) => {
            if (AI_PACK_PURCHASE_ENABLED && onBuyPack && packKey) {
              setBusy(true);
              try {
                await onBuyPack(packKey);
              } finally {
                setBusy(false);
              }
              return;
            }
            setLimit(null);
            onOpenUsage();
          }}
        />
      )}
    </>
  );
}
