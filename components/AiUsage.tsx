'use client';

/**
 * EA credit wallet UI (lib/ai-allowance.ts):
 *  - AiCreditBar / AiCreditBarLive  compact bar (% left) in the app header, always visible
 *  - AiUsageMeter / AiUsageCard     Profile → Billing "AI credits" card
 *  - AiUsageWarningBanner           one-time heads-up at 80% used
 *  - AiLimitReachedDialog           out-of-credits screen with "Add credits"
 *  - AiAllowanceWatcher             watches AI API responses, refreshes the bar, shows the two above
 *
 * Store apps (iOS / Android): no prices and no buy buttons (Apple 3.1.1 / Google Play
 * payments policy) — they show "Manage on the web" text instead.
 */
import * as React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useIsNativeApp } from '@/lib/native-app';
import {
  AI_ACTION_COSTS,
  AI_ALLOWANCE_REACHED,
  AI_FEATURE_ORDER,
  AI_MONTHLY_CREDITS,
  AI_TRIAL_RAMP,
  LIVE_QUOTE_CREDITS,
  creditCost,
  formatCredits,
  formatResetDate,
  isMeteredApiPath,
  WARN_PERCENT,
  type AiPackKey,
  type AllowanceReachedPayload,
  type CreditWallet,
} from '@/lib/ai-allowance';

export type AiUsageResponse = {
  available: boolean;
  enforced: boolean;
  periodStart: string;
  periodEnd: string;
  basis: 'billing' | 'anniversary' | 'calendar';
  /** 'trial' = free trial not paid yet (smaller wallet). */
  tier?: 'paid' | 'trial';
  trialEndsAt?: string | null;
  /** Trial first week: when the 100-credit limit ends and the trial wallet grows. */
  trialRampEndsAt?: string | null;
  wallet: CreditWallet;
  receptionist: { active: boolean; minutesUsed: number; minutesCap: number; minutesIncluded: number; periodEnd: string } | null;
  isCrew?: boolean;
  packs: Array<{
    key: AiPackKey;
    short: string;
    priceDisplay: string;
    requiresReceptionistAddon: boolean;
    /** false until the Stripe price is configured → "Coming soon". */
    purchasable?: boolean;
  }>;
};

/** Packs can be bought from the web app (one-time Stripe Checkout; each pack also needs its price id). */
export const AI_PACK_PURCHASE_ENABLED = true;

export const MANAGE_ON_WEB_TEXT = 'AI credits are managed in your EstimateAce account on the web at estimateace.com.';

/** Window event carrying a fresh AiUsageResponse (watcher → header bar / Billing card). */
export const AI_USAGE_EVENT = 'ea:ai-usage';

function barColor(w: CreditWallet): string {
  return w.level >= 100 ? 'bg-red-500' : w.level >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
}

function Bar({ wallet, className = 'h-3' }: { wallet: CreditWallet; className?: string }) {
  return (
    <div
      className={`w-full rounded-full bg-slate-200 ${className}`}
      role="progressbar"
      aria-label="AI credits left"
      aria-valuenow={wallet.percentRemaining}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className={`rounded-full ${barColor(wallet)} ${className}`} style={{ width: `${wallet.percentRemaining}%` }} />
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

/** Compact always-visible bar: "⚡ AI credits 72%" (depletes as credits are used). */
export function AiCreditBar({ wallet, onClick }: { wallet: CreditWallet; onClick?: () => void }) {
  const pct = wallet.percentRemaining;
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
      title={`${formatCredits(wallet.remaining)} of ${formatCredits(wallet.limit)} EA credits left`}
      data-testid="ai-credit-bar"
    >
      <span aria-hidden>⚡</span>
      <span className="hidden sm:inline font-medium">AI credits</span>
      <span className="w-16 sm:w-24">
        <Bar wallet={wallet} className="h-2" />
      </span>
      <span className={`tabular-nums font-semibold ${wallet.level >= 100 ? 'text-red-600' : wallet.level >= 80 ? 'text-amber-700' : 'text-emerald-700'}`}>
        {pct}%
      </span>
    </button>
  );
}

async function fetchUsage(getAccessToken: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): Promise<AiUsageResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetchImpl('/api/ai-usage', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const json = await res.json().catch(() => null);
  return res.ok && json && json.wallet ? (json as AiUsageResponse) : null;
}

function publishUsage(u: AiUsageResponse) {
  try {
    window.dispatchEvent(new CustomEvent<AiUsageResponse>(AI_USAGE_EVENT, { detail: u }));
  } catch {
    /* ignore */
  }
}

/** Loads the wallet once, then follows AI_USAGE_EVENT updates from the watcher. */
function useAiUsage(getAccessToken: () => Promise<string | null>, refreshKey = 0): AiUsageResponse | null {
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
    const onUsage = (e: Event) => {
      const u = (e as CustomEvent<AiUsageResponse>).detail;
      if (alive && u?.wallet) setUsage(u);
    };
    window.addEventListener(AI_USAGE_EVENT, onUsage);
    return () => {
      alive = false;
      window.removeEventListener(AI_USAGE_EVENT, onUsage);
    };
  }, [refreshKey]);
  return usage;
}

/** Header bar wired to /api/ai-usage (hidden until the wallet is live). */
export function AiCreditBarLive({
  getAccessToken,
  onOpenUsage,
}: {
  getAccessToken: () => Promise<string | null>;
  onOpenUsage: () => void;
}) {
  const usage = useAiUsage(getAccessToken);
  if (!usage || !usage.enforced) return null;
  return <AiCreditBar wallet={usage.wallet} onClick={onOpenUsage} />;
}

/** What one action costs, e.g. "Photo estimates — 9–13 credits". */
export function creditCostLabel(feature: (typeof AI_FEATURE_ORDER)[number]): string {
  const min = creditCost(feature);
  const max = Math.max(min, creditCost(feature, { photos: 5, uiPack: true }));
  return min === max ? `${min} credits` : `${min}–${max} credits`;
}

/** Presentational Billing card (no fetching) — used by the card and the preview harness. */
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
  const w = usage.wallet;
  const reset = formatResetDate(usage.periodEnd);
  const trial = usage.tier === 'trial';
  const trialEnd = usage.trialEndsAt ? formatResetDate(usage.trialEndsAt) : '';
  const rampEnd = trial && usage.trialRampEndsAt ? formatResetDate(usage.trialRampEndsAt) : '';
  const packs = usage.packs.filter((p) => !p.requiresReceptionistAddon || usage.receptionist?.active);
  return (
    <Card className="border-emerald-200" data-testid="ai-usage-card">
      <CardContent className="p-6 space-y-4">
        <div>
          <h3 className="font-semibold text-lg text-[#1e293b]">⚡ AI credits</h3>
          <p className="text-sm text-gray-600">
            {trial ? 'Your free trial includes a smaller monthly balance of EA credits' : `Your plan includes ${formatCredits(AI_MONTHLY_CREDITS.paid)} EA credits a month`} for
            AI quotes, photo estimates, rewrites, receipts, renders, language translation and more.
            {reset ? ` Credits reset on ${reset}` : ' Credits reset each billing month'}
            {usage.basis === 'billing' ? ' (your billing date)' : usage.basis === 'anniversary' ? ' (your signup date)' : ''}.
          </p>
          {trial && (
            <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 p-2 text-sm text-sky-950" data-testid="ai-usage-trial-note">
              When your paid plan begins{trialEnd ? ` on ${trialEnd}` : ''}, you get {formatCredits(AI_MONTHLY_CREDITS.paid)} EA credits every month.
            </p>
          )}
          {rampEnd && (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950" data-testid="ai-usage-trial-ramp-note">
              Your first week includes {formatCredits(AI_TRIAL_RAMP.credits)} EA credits. On {rampEnd} your free trial balance goes up to{' '}
              {formatCredits(AI_MONTHLY_CREDITS.trial)}.
            </p>
          )}
        </div>

        <div className="space-y-2" data-testid="ai-credit-meter">
          <div className="flex items-end justify-between gap-2">
            <div className="text-3xl font-bold tabular-nums text-[#1e293b]">
              {w.percentRemaining}%<span className="ml-1 text-sm font-medium text-slate-500">left</span>
            </div>
            <div className="text-sm text-slate-600 tabular-nums">
              {formatCredits(w.remaining)} of {formatCredits(w.limit)} credits
              {w.bonus > 0 ? <span className="text-xs text-slate-500"> (incl. +{formatCredits(w.bonus)} added)</span> : null}
            </div>
          </div>
          <Bar wallet={w} className="h-4" />
          {w.level >= 100 ? (
            <p className="text-sm font-medium text-red-700">You&apos;re out of AI credits. Add credits to keep using AI, or wait for the reset.</p>
          ) : w.level >= 80 ? (
            <p className="text-sm font-medium text-amber-800">You&apos;ve used {w.percentUsed}% of this month&apos;s AI credits.</p>
          ) : null}
          {!usage.available && <p className="text-xs text-slate-500">Your balance updates after your first AI action this month.</p>}
        </div>

        <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium text-[#1e293b]">What does each AI action cost?</summary>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="ai-credit-costs">
            {AI_FEATURE_ORDER.map((f) => (
              <li key={f}>
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{AI_ACTION_COSTS[f].label}</span>
                  <span className="shrink-0 tabular-nums text-slate-600">{creditCostLabel(f)}</span>
                </div>
                <p className="text-xs text-slate-500">{AI_ACTION_COSTS[f].description}</p>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">Failed AI requests are refunded automatically. If live material prices can&apos;t be found, the extra {LIVE_QUOTE_CREDITS.searchExtra} credits come back and the quote uses built-in pricing.</p>
        </details>

        {usage.receptionist?.active && (
          <div className="space-y-1" data-testid="ai-usage-receptionist-minutes">
            <div className="flex justify-between text-sm">
              <span className="font-medium">AI Phone Receptionist minutes</span>
              <span className="text-slate-700">
                {usage.receptionist.minutesUsed} / {usage.receptionist.minutesCap}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-200">
              <div
                className="h-2 rounded-full bg-emerald-500"
                style={{
                  width: `${Math.max(0, 100 - Math.round((usage.receptionist.minutesUsed / Math.max(1, usage.receptionist.minutesCap)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        <div className="border-t pt-4 space-y-2" id="ai-add-credits">
          <div className="font-semibold text-sm text-[#1e293b]">Add more credits</div>
          {nativeApp ? (
            <ManageOnWeb />
          ) : usage.isCrew ? (
            <p className="text-sm text-slate-600">You share your account owner&apos;s AI credits. Ask them to add more.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {packs.map((p) => {
                  const canBuy = AI_PACK_PURCHASE_ENABLED && p.purchasable !== false && Boolean(onBuyPack);
                  return (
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
                          {busyPack === p.key ? 'Opening…' : 'Add'}
                        </Button>
                      ) : (
                        <span className="text-xs text-slate-500">Coming soon</span>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500">
                One-time charges (no subscription). Added credits are used after your monthly credits and expire when
                credits reset. Adding credits during your free trial does not end it.
              </p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Billing card: loads /api/ai-usage and renders the meter. */
export function AiUsageCard({
  getAccessToken,
  onBuyPack,
  busyPack,
  refreshKey = 0,
}: {
  getAccessToken: () => Promise<string | null>;
  onBuyPack?: (key: AiPackKey) => void;
  busyPack?: AiPackKey | null;
  /** Bump to reload (e.g. after a pack purchase is credited). */
  refreshKey?: number;
}) {
  const nativeApp = useIsNativeApp();
  const usage = useAiUsage(getAccessToken, refreshKey);
  if (!usage || !usage.enforced) return null;
  return <AiUsageMeter usage={usage} nativeApp={nativeApp} onBuyPack={onBuyPack} busyPack={busyPack} />;
}

/** One-time heads-up at 80% used (fixed at the bottom of the screen). */
export function AiUsageWarningBanner({
  wallet,
  periodEnd,
  nativeApp = false,
  onOpenUsage,
  onDismiss,
}: {
  wallet: CreditWallet;
  periodEnd: string;
  nativeApp?: boolean;
  onOpenUsage: () => void;
  onDismiss: () => void;
}) {
  const reset = formatResetDate(periodEnd);
  return (
    <div
      role="status"
      data-testid="ai-usage-warning"
      className="fixed inset-x-3 bottom-20 z-[60] mx-auto max-w-lg rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-lg sm:bottom-6"
    >
      <div className="font-semibold">Heads up: {wallet.percentUsed}% of your AI credits used</div>
      <p className="text-sm mt-1">
        {formatCredits(wallet.remaining)} of {formatCredits(wallet.limit)} EA credits left this month
        {reset ? `. Credits reset on ${reset}.` : '.'}
        {nativeApp ? ' You can add more on the web.' : ' You can add more anytime.'}
      </p>
      <div className="mt-3 mb-1">
        <Bar wallet={wallet} className="h-2" />
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" className="bg-amber-600 hover:bg-amber-700 text-white" onClick={onOpenUsage}>
          See credits
        </Button>
        <Button size="sm" variant="outline" onClick={onDismiss}>
          Got it
        </Button>
      </div>
    </div>
  );
}

/** Out-of-credits screen: "Add credits" (web) or "Manage on the web" (store apps). */
export function AiLimitReachedDialog({
  limit,
  nativeApp,
  busy,
  isCrew = false,
  onBuyMore,
  onOpenUsage,
  onClose,
}: {
  limit: AllowanceReachedPayload;
  nativeApp: boolean;
  busy?: boolean;
  isCrew?: boolean;
  onBuyMore: () => void;
  onOpenUsage: () => void;
  onClose: () => void;
}) {
  const reset = formatResetDate(limit.resetsAt);
  const trial = limit.tier === 'trial';
  const trialEnd = limit.trialEndsAt ? formatResetDate(limit.trialEndsAt) : '';
  const rampEnd = trial && limit.trialRampEndsAt ? formatResetDate(limit.trialRampEndsAt) : '';
  const empty = limit.remaining <= 0;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" data-testid="ai-limit-dialog">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4">
        <div className="text-4xl" aria-hidden>
          ⚡
        </div>
        <h2 className="text-xl font-semibold text-[#1e293b]">
          {empty ? "You're out of AI credits" : 'Not enough AI credits for this'}
        </h2>
        <div className="h-3 w-full rounded-full bg-slate-200" aria-hidden>
          <div
            className="h-3 rounded-full bg-red-500"
            style={{ width: `${limit.limit > 0 ? Math.round((limit.remaining / limit.limit) * 100) : 0}%` }}
          />
        </div>
        <p className="text-sm text-slate-700">
          {empty ? (
            <>You&apos;ve used all {formatCredits(limit.limit)} EA credits {rampEnd ? 'for your first week' : 'this month'}. </>
          ) : (
            <>
              You have {formatCredits(limit.remaining)} credits left and this {AI_ACTION_COSTS[limit.feature]?.noun || 'action'} needs{' '}
              {limit.needed}.{' '}
            </>
          )}
          {rampEnd ? null : reset ? (
            <>
              Credits reset on <strong>{reset}</strong>.
            </>
          ) : (
            'Credits reset next month.'
          )}{' '}
          Everything else in EstimateAce keeps working.
        </p>
        {trial && (
          <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950" data-testid="ai-limit-trial-note">
            Free trials include a smaller credit balance. When your paid plan starts
            {trialEnd ? (
              <>
                {' '}
                on <strong>{trialEnd}</strong>
              </>
            ) : null}
            , you get <strong>{formatCredits(limit.paidMonthly)} EA credits</strong> every month.
          </p>
        )}
        {rampEnd && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" data-testid="ai-limit-trial-ramp-note">
            Your first week of the free trial includes {formatCredits(AI_TRIAL_RAMP.credits)} EA credits. On <strong>{rampEnd}</strong> your
            trial balance goes up to {formatCredits(AI_MONTHLY_CREDITS.trial)}.
          </p>
        )}
        {nativeApp ? (
          <ManageOnWeb />
        ) : isCrew ? (
          <p className="text-sm text-slate-600">You share your account owner&apos;s AI credits. Ask them to add more.</p>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1">
          {!nativeApp && !isCrew && (
            <Button className="bg-[#10b981] hover:bg-[#059669] text-white" disabled={busy} onClick={onBuyMore} data-testid="ai-limit-add-credits">
              {busy ? 'Opening…' : 'Add credits'}
            </Button>
          )}
          <Button variant="outline" onClick={onOpenUsage}>
            See credits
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

/** localStorage key: the 80% heads-up is shown once per wallet period. */
export function warnKey(periodStart: string): string {
  return `ea_ai_credits_warn_${periodStart}_${WARN_PERCENT}`;
}

/**
 * Mount once in the signed-in app. Watches the metered AI API calls:
 *  - 402 { code: 'ai_credits_needed' } → out-of-credits screen
 *  - successful call → refresh the wallet (debounced), update the bars, show the 80% heads-up once
 */
export function AiAllowanceWatcher({
  getAccessToken,
  onOpenUsage,
  onAddCredits,
}: {
  getAccessToken: () => Promise<string | null>;
  /** Open Profile → Billing at the AI credits card. */
  onOpenUsage: () => void;
  /** Phase 2: open the add-credits choice / Checkout. Without it "Add credits" opens the card. */
  onAddCredits?: () => Promise<void> | void;
}) {
  const nativeApp = useIsNativeApp();
  const [limit, setLimit] = React.useState<AllowanceReachedPayload | null>(null);
  const [warning, setWarning] = React.useState<{ wallet: CreditWallet; periodEnd: string; key: string } | null>(null);
  const [isCrew, setIsCrew] = React.useState(false);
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
            publishUsage(u);
            setIsCrew(Boolean(u.isCrew));
            if (u.wallet.level >= 80 && u.wallet.level < 100) {
              const key = warnKey(u.periodStart);
              let seen = false;
              try {
                seen = Boolean(localStorage.getItem(key));
              } catch {
                /* ignore */
              }
              if (!seen) setWarning({ wallet: u.wallet, periodEnd: u.periodEnd, key });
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
                if (j && j.code === AI_ALLOWANCE_REACHED) {
                  setLimit(j as AllowanceReachedPayload);
                  checkUsage();
                }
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
          wallet={warning.wallet}
          periodEnd={warning.periodEnd}
          nativeApp={nativeApp}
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
          isCrew={isCrew}
          busy={busy}
          onClose={() => setLimit(null)}
          onOpenUsage={() => {
            setLimit(null);
            onOpenUsage();
          }}
          onBuyMore={async () => {
            if (AI_PACK_PURCHASE_ENABLED && onAddCredits) {
              setBusy(true);
              try {
                await onAddCredits();
              } finally {
                setBusy(false);
              }
              setLimit(null);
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
