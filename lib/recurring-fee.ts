/**
 * Card processing fee on a client recurring plan (the second line on the Stripe subscription).
 *
 * ONE calculation, used by both Stripe Checkout (createClientRecurringCheckout) and the client
 * approval page (GET /api/client/recurring), so the client sees on the page exactly what Stripe
 * will charge. The fee only exists when the owner turned on "Charge customers a credit card
 * processing fee" (chargeCCFee) in Profile. Off means no fee line and nothing shown.
 *
 * Pure (no app or Stripe imports) so it can be unit tested and imported from the browser.
 */
import { computeStripeCardFee, type StripeFeeBreakdown } from '@/lib/stripe-fees';

/** The fee breakdown Checkout puts on the subscription: zero when the owner does not charge fees. */
export function recurringCardFee(amount: number, chargeFees: boolean): StripeFeeBreakdown {
  return computeStripeCardFee(amount, { chargeFees: chargeFees === true });
}

function usd(n: number): string {
  return `$${Number(n || 0).toFixed(2)}`;
}

export type RecurringFeeView = {
  /** Rule in words, e.g. "2.9% + $0.30 per charge" */
  ruleLabel: string;
  /** Fee per charge, e.g. "$4.65" */
  feeAmountLabel: string;
  /** Service amount + fee per charge, e.g. "$154.65" */
  totalLabel: string;
  feeAmount: number;
  totalAmount: number;
};

/** What the approval page shows. null when no fee applies (setting off, or zero fee). */
export function recurringFeeView(amount: number, chargeFees: boolean): RecurringFeeView | null {
  if (chargeFees !== true) return null;
  const fee = recurringCardFee(amount, true);
  if (!(fee.feeAmount > 0)) return null;
  const percent = fee.percentRate > 0 ? `${fee.percentRate}%` : '';
  const fixed = fee.fixedFee > 0 ? usd(fee.fixedFee) : '';
  const rule = [percent, fixed].filter(Boolean).join(' + ');
  return {
    ruleLabel: `${rule} per charge`,
    feeAmountLabel: usd(fee.feeAmount),
    totalLabel: usd(fee.totalAmount),
    feeAmount: fee.feeAmount,
    totalAmount: fee.totalAmount,
  };
}
