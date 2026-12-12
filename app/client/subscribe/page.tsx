'use client';

import { useEffect, useMemo, useRef, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  APPROVE_AND_SET_UP_CARD_LABEL,
  SET_UP_CARD_LABEL,
  approvalStepView,
  approveAndSetUpCard,
} from '@/lib/recurring-client-approval';

type PlanView = {
  id: string;
  serviceName: string;
  clientName: string;
  amount: number;
  interval: string;
  intervalLabel: string;
  description: string;
  status: string;
  address: string;
  amountLabel: string;
  clientApprovedAt?: string | null;
  companyName?: string;
  companyPhone?: string;
  companyEmail?: string;
  /** Card fee per charge when the contractor passes it on; null/absent when there is none */
  processingFee?: {
    ruleLabel: string;
    feeAmountLabel: string;
    totalLabel: string;
  } | null;
};

function SubscribeInner() {
  const searchParams = useSearchParams();
  const token = useMemo(() => String(searchParams.get('token') || '').trim(), [searchParams]);
  const subscribed = searchParams.get('subscribed');

  const [plan, setPlan] = useState<PlanView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [approvedLocal, setApprovedLocal] = useState(false);
  // Blocks a second click before React re-renders the disabled button
  const inFlight = useRef(false);

  const reload = async () => {
    const res = await fetch(`/api/client/recurring?token=${encodeURIComponent(token)}`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not load this service plan.');
    setPlan(json.plan);
    if (json.plan?.clientApprovedAt || json.plan?.status === 'approved' || json.plan?.status === 'active' || json.plan?.status === 'past_due') {
      setApprovedLocal(true);
    }
  };

  useEffect(() => {
    if (!token) {
      setError('This link is missing. Ask your contractor to send a new approval email.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        await reload();
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Network error loading plan.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const isApproved =
    approvedLocal ||
    !!plan?.clientApprovedAt ||
    plan?.status === 'approved' ||
    plan?.status === 'active' ||
    plan?.status === 'past_due' ||
    subscribed === '1';
  const isActive = plan?.status === 'active' || plan?.status === 'past_due' || subscribed === '1';
  const stepView = approvalStepView({ isApproved, isActive });
  // Same fee Stripe Checkout will add (the server computes it once for both). Nothing shown when the fee is off.
  const fee = !isActive ? plan?.processingFee || null : null;

  /**
   * One action: record the approval (same POST action 'approve' as before),
   * then open card setup. If the approval fails, card setup is not opened.
   */
  const approveAndSubscribe = async () => {
    if (!token || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    let redirecting = false;
    try {
      const result = await approveAndSetUpCard({
        alreadyApproved: isApproved,
        call: async (action) => {
          const res = await fetch('/api/client/recurring', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, action }),
          });
          const json = await res.json().catch(() => ({}));
          return { ok: res.ok, status: res.status, json };
        },
      });
      if (result.kind !== 'approval_failed' && (result.approvedNow || result.kind === 'redirect')) {
        setApprovedLocal(true);
      }
      if (result.kind === 'redirect') {
        redirecting = true;
        window.location.href = result.url;
        return;
      }
      setError(result.error);
      // Approval may be recorded even if card setup failed: refresh so the
      // "Set up card" button shows instead of asking them to approve again.
      if (result.kind === 'checkout_failed') {
        await reload().catch(() => {});
      }
    } finally {
      if (!redirecting) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <p className="text-slate-600">Loading…</p>
      </div>
    );
  }

  if (error && !plan) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md w-full bg-white rounded-2xl border shadow-sm p-6 text-center">
          <h1 className="text-xl font-semibold mb-2">Link problem</h1>
          <p className="text-slate-600">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-lg mx-auto bg-white rounded-2xl border shadow-sm overflow-hidden">
        <div className="bg-teal-700 text-white px-6 py-5">
          <p className="text-sm text-teal-100">{plan?.companyName || 'Your contractor'}</p>
          <h1 className="text-2xl font-bold mt-1">{plan?.serviceName}</h1>
          <p className="text-teal-50 mt-1">
            {plan?.amountLabel} {plan?.intervalLabel}
          </p>
        </div>

        <div className="p-6 space-y-4">
          {subscribed === '1' && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 text-sm">
              You&apos;re set up — thanks! Your contractor will bill this service automatically.
            </div>
          )}
          {subscribed === '0' && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 text-sm">
              Checkout was cancelled. You can try again below anytime.
            </div>
          )}

          {isApproved && !isActive && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 text-sm font-medium">
              ✓ You approved these recurring charges
              {plan?.clientApprovedAt
                ? ` on ${new Date(plan.clientApprovedAt).toLocaleString()}`
                : ''}
              . Next step: set up your payment method.
            </div>
          )}

          {plan?.clientName ? (
            <div>
              <p className="text-sm text-slate-500">Client</p>
              <p className="font-semibold">{plan.clientName}</p>
            </div>
          ) : null}
          {plan?.address ? (
            <div>
              <p className="text-sm text-slate-500">Service address</p>
              <p className="font-medium text-slate-800">{plan.address}</p>
            </div>
          ) : null}
          {plan?.description ? (
            <div className="rounded-xl bg-slate-50 border p-4 text-sm text-slate-700 whitespace-pre-wrap">
              {plan.description}
            </div>
          ) : null}

          <div className="rounded-xl border-2 border-teal-200 bg-teal-50 p-4 text-center">
            <p className="text-sm text-teal-800">Recurring charge to approve</p>
            <p className="text-3xl font-bold text-teal-900 mt-1">
              {plan?.amountLabel}
              <span className="text-base font-semibold text-teal-700"> / {plan?.interval}</span>
            </p>
          </div>

          {fee && (
            <div
              className="rounded-xl border bg-slate-50 p-4 text-sm text-slate-700 space-y-1.5"
              data-testid="card-fee-breakdown"
            >
              <div className="flex justify-between gap-3">
                <span>Service</span>
                <span className="font-medium">{plan?.amountLabel}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span>Card processing fee ({fee.ruleLabel})</span>
                <span className="font-medium">{fee.feeAmountLabel}</span>
              </div>
              <div className="flex justify-between gap-3 border-t pt-1.5 font-semibold text-slate-900">
                <span>Total each charge</span>
                <span>
                  {fee.totalLabel} / {plan?.interval}
                </span>
              </div>
            </div>
          )}

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          {stepView === 'active' ? (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-center text-emerald-900 font-semibold">
              ✓ Approved &amp; subscription active
            </div>
          ) : (
            <div className="space-y-3">
              {stepView === 'approve_and_set_up_card' ? (
                <Button
                  className="w-full py-7 text-lg bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold shadow-md"
                  disabled={busy || plan?.status === 'canceled'}
                  onClick={() => void approveAndSubscribe()}
                >
                  {busy ? 'Saving approval…' : APPROVE_AND_SET_UP_CARD_LABEL}
                </Button>
              ) : (
                <Button
                  className="w-full py-7 text-lg bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold"
                  disabled={busy || plan?.status === 'canceled'}
                  onClick={() => void approveAndSubscribe()}
                >
                  {busy
                    ? 'Starting secure checkout…'
                    : `${SET_UP_CARD_LABEL} — ${fee ? fee.totalLabel : plan?.amountLabel} ${plan?.intervalLabel}`}
                </Button>
              )}
            </div>
          )}

          {(plan?.companyPhone || plan?.companyEmail) && (
            <div className="pt-2 border-t text-sm text-slate-600">
              <p className="font-medium text-slate-800">Questions?</p>
              {plan.companyPhone ? <p>Phone: {plan.companyPhone}</p> : null}
              {plan.companyEmail ? <p>Email: {plan.companyEmail}</p> : null}
            </div>
          )}

          <p className="text-[11px] text-center text-slate-500 leading-relaxed">
            You are approving charges from your contractor for this service only. This is not an
            EstimateAce software subscription.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function ClientSubscribePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
          <p className="text-slate-600">Loading…</p>
        </div>
      }
    >
      <SubscribeInner />
    </Suspense>
  );
}
