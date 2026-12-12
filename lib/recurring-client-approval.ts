/**
 * Client-facing recurring charges approval step (app/client/subscribe).
 * One button, "Approve and set up card": records the approval exactly as the old
 * "Approve recurring charges" button did, then opens card setup (Stripe Checkout).
 * Pure flow logic so it can be unit tested without the browser.
 */

export const APPROVE_AND_SET_UP_CARD_LABEL = 'Approve and set up card';
export const SET_UP_CARD_LABEL = 'Set up card';

export type PlanApprovalInput = {
  clientApprovedAt?: string | null;
  status?: string | null;
};

/** Same rule the page used before: approved timestamp, approved/active status, or a successful return from checkout. */
export function isPlanApproved(
  plan: PlanApprovalInput | null | undefined,
  opts: { approvedLocal?: boolean; subscribed?: string | null } = {}
): boolean {
  return (
    !!opts.approvedLocal ||
    !!plan?.clientApprovedAt ||
    plan?.status === 'approved' ||
    plan?.status === 'active' ||
    plan?.status === 'past_due' ||
    opts.subscribed === '1'
  );
}

export type ApprovalStepView = 'active' | 'approve_and_set_up_card' | 'set_up_card';

/** Which controls the approval step shows. */
export function approvalStepView(input: { isApproved: boolean; isActive: boolean }): ApprovalStepView {
  if (input.isActive) return 'active';
  return input.isApproved ? 'set_up_card' : 'approve_and_set_up_card';
}

export type ApiCall = (
  action: 'approve' | 'checkout'
) => Promise<{ ok: boolean; status?: number; json?: Record<string, unknown> }>;

export type ApproveAndSetUpResult =
  | { kind: 'redirect'; url: string; approvedNow: boolean }
  | { kind: 'approval_failed'; error: string }
  | { kind: 'checkout_failed'; error: string; approvedNow: boolean };

/**
 * Records approval (unless already approved), then starts card setup.
 * If the approval fails, card setup is NOT started.
 * If card setup fails after approval, the approval stays recorded and the page
 * falls back to the "Set up card" button.
 */
export async function approveAndSetUpCard(input: {
  alreadyApproved: boolean;
  call: ApiCall;
}): Promise<ApproveAndSetUpResult> {
  let approvedNow = false;
  if (!input.alreadyApproved) {
    let res: { ok: boolean; json?: Record<string, unknown> };
    try {
      res = await input.call('approve');
    } catch {
      return { kind: 'approval_failed', error: 'Network error. Try again.' };
    }
    if (!res.ok) {
      return { kind: 'approval_failed', error: res.json?.error as string | undefined || 'Could not record approval.' };
    }
    approvedNow = true;
  }

  let res: { ok: boolean; json?: Record<string, unknown> };
  try {
    res = await input.call('checkout');
  } catch {
    return { kind: 'checkout_failed', error: 'Network error. Try again.', approvedNow };
  }
  if (!res.ok || !res.json?.url) {
    return {
      kind: 'checkout_failed',
      error: res.json?.error as string | undefined || 'Could not start payment setup.',
      approvedNow,
    };
  }
  return { kind: 'redirect', url: String(res.json?.url), approvedNow };
}
