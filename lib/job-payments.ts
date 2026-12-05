import { guardStripeAccountIdPatch, type ConnectIdChangeReason } from '@/lib/connect-account-id-guard';
import type Stripe from 'stripe';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getStripe, getAppUrl, getStripeMode } from '@/lib/stripe-server';
import { computeStripeCardFee, detectDepositOverpayment, shouldPassProcessingFeeToPayee } from '@/lib/stripe-fees';
import {
  CONNECT_ACCOUNT_CONTROLLER,
  CONNECT_ACCOUNT_CREATE_API_VERSION,
  accountTypeFromStripe,
} from '@/lib/connect-account-params';

export type PaymentAccountRow = {
  user_id: string;
  stripe_account_id: string | null;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  account_type: string;
};

export async function getPaymentAccount(userId: string): Promise<PaymentAccountRow | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  const { data, error } = await admin
    .from('payment_accounts')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    console.warn('payment_accounts read:', error.message);
    return null;
  }
  return data as PaymentAccountRow | null;
}

export async function upsertPaymentAccount(
  userId: string,
  patch: Partial<PaymentAccountRow>,
  reason: ConnectIdChangeReason = 'other'
): Promise<{ ok: boolean; error?: string }> {
  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, error: 'Missing SUPABASE_SERVICE_ROLE_KEY' };
  let safePatch: Record<string, unknown> = { ...patch };
  if (Object.prototype.hasOwnProperty.call(patch, 'stripe_account_id')) {
    // Never wipe or swap a linked Connect account id without a trace.
    const existing = await getPaymentAccount(userId);
    const decision = guardStripeAccountIdPatch(existing?.stripe_account_id, safePatch, reason);
    safePatch = decision.patch;
    if (decision.action === 'blocked_clear') {
      console.error('payment_accounts: refused to clear stripe_account_id (only an explicit deauthorize may)', {
        userId,
        keptAccountId: decision.previousId,
        reason,
      });
    } else if (decision.action === 'clear' || decision.action === 'replace') {
      console.warn('payment_accounts: stripe_account_id changed', {
        userId,
        from: decision.previousId,
        to: decision.nextId,
        reason,
      });
    }
  }
  const { error } = await admin.from('payment_accounts').upsert(
    {
      user_id: userId,
      ...safePatch,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Message shown when a contractor has not finished Stripe Connect onboarding. */
export const CARD_PAYMENTS_NOT_SET_UP =
  'Card payments are not set up for this contractor yet. Please use another payment method or contact your contractor.';
export const CARD_PAYMENTS_NOT_SET_UP_CODE = 'card_payments_not_set_up';

/** Stripe Checkout: expires_at must be at least 30 minutes and at most 24 hours from now. */
export const JOB_CHECKOUT_EXPIRES_MIN_SECONDS = 30 * 60;
export const JOB_CHECKOUT_EXPIRES_MAX_SECONDS = 24 * 60 * 60;
/** New job Checkout sessions expire after 24 hours (Stripe's maximum). */
export const JOB_CHECKOUT_EXPIRES_IN_SECONDS = JOB_CHECKOUT_EXPIRES_MAX_SECONDS;

export function jobCheckoutExpiresAt(nowMs: number = Date.now()): number {
  const nowSec = Math.floor(nowMs / 1000);
  const windowSec = Math.min(
    JOB_CHECKOUT_EXPIRES_MAX_SECONDS,
    Math.max(JOB_CHECKOUT_EXPIRES_MIN_SECONDS, JOB_CHECKOUT_EXPIRES_IN_SECONDS)
  );
  return nowSec + windowSec;
}

export const JOB_PAYMENT_OVERPAY_ADMIN_EMAIL = 'admin@estimateace.com';

/**
 * Expire other open Checkout sessions for this document on the contractor's connected
 * account so a link opened before the deposit was covered cannot still be paid.
 * Never refunds — expire only. Failures are logged and ignored.
 */
export async function expireOpenJobCheckoutSessions(input: {
  invoiceId: string;
  stripeAccount: string;
  exceptSessionId?: string;
}): Promise<{ expired: string[]; errors: string[] }> {
  const expired: string[] = [];
  const errors: string[] = [];
  const stripe = getStripe();
  if (!stripe || !input.stripeAccount || !input.invoiceId) return { expired, errors };
  try {
    const listed = await stripe.checkout.sessions.list(
      { status: 'open', limit: 100 },
      { stripeAccount: input.stripeAccount }
    );
    for (const session of listed?.data || []) {
      if (!session?.id || session.id === input.exceptSessionId) continue;
      if (String(session.metadata?.purpose || '') !== 'job_payment') continue;
      if (String(session.metadata?.invoice_id || '') !== input.invoiceId) continue;
      try {
        await stripe.checkout.sessions.expire(session.id, undefined, {
          stripeAccount: input.stripeAccount,
        });
        expired.push(session.id);
      } catch (e: unknown) {
        errors.push(`${session.id}: ${(e as Error)?.message || String(e)}`);
      }
    }
  } catch (e: unknown) {
    errors.push((e as Error)?.message || String(e));
  }
  if (expired.length || errors.length) {
    console.info('job checkout expire open sessions', {
      invoiceId: input.invoiceId,
      expired: expired.length,
      errors: errors.length,
    });
  }
  return { expired, errors };
}


/** True when Stripe says the connected account id does not exist (deleted, or test vs live key mismatch). */
export function isNoSuchAccountError(e: unknown): boolean {
  const err = e as { code?: string; message?: string; raw?: { code?: string; message?: string } } | null;
  const code = String(err?.code || err?.raw?.code || '');
  const msg = String(err?.message || err?.raw?.message || '');
  if (/no such account/i.test(msg)) return true;
  if (/account.*(does not exist|not connected to your platform|was deleted)/i.test(msg)) return true;
  return code === 'account_invalid' && /account/i.test(msg);
}

function accountTypeFrom(acct: Stripe.Account | null | undefined, fallback = 'express'): string {
  return accountTypeFromStripe(acct, fallback);
}

/**
 * Stripe could not find the stored connected account (deleted, revoked, or a test/live key
 * mismatch). Keep the id so it can be investigated and relinked; only mark it not ready.
 */
async function markConnectAccountUnreachable(userId: string, accountId: string | null, where: string): Promise<void> {
  console.error('Connect account not reachable in Stripe; keeping stored id, marking not ready', {
    userId,
    accountId,
    where,
  });
  await upsertPaymentAccount(userId, {
    charges_enabled: false,
    payouts_enabled: false,
    details_submitted: false,
  });
}

/** Explicit disconnect only: the contractor removed EstimateAce from their Stripe account. */
export async function clearPaymentAccountOnDeauthorize(accountId: string): Promise<{ ok: boolean; matched: boolean; error?: string }> {
  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, matched: false, error: 'Missing SUPABASE_SERVICE_ROLE_KEY' };
  const { data, error } = await admin
    .from('payment_accounts')
    .select('user_id')
    .eq('stripe_account_id', accountId);
  if (error) return { ok: false, matched: false, error: error.message };
  const rows = (data || []) as { user_id: string }[];
  for (const r of rows) {
    const res = await upsertPaymentAccount(
      r.user_id,
      { stripe_account_id: null, charges_enabled: false, payouts_enabled: false, details_submitted: false },
      'deauthorized'
    );
    if (!res.ok) return { ok: false, matched: true, error: res.error };
  }
  return { ok: true, matched: rows.length > 0 };
}

/** Refresh Connect account flags from Stripe */
export async function syncConnectAccountStatus(userId: string): Promise<{
  ok: boolean;
  account: PaymentAccountRow | null;
  error?: string;
}> {
  const stripe = getStripe();
  if (!stripe) return { ok: false, account: null, error: 'Stripe not configured' };

  const existing = await getPaymentAccount(userId);
  if (!existing?.stripe_account_id) {
    return { ok: true, account: existing };
  }

  try {
    const acct = await stripe.accounts.retrieve(existing.stripe_account_id);
    const row: Partial<PaymentAccountRow> = {
      stripe_account_id: acct.id,
      charges_enabled: !!acct.charges_enabled,
      payouts_enabled: !!acct.payouts_enabled,
      details_submitted: !!acct.details_submitted,
      account_type: accountTypeFrom(acct, existing.account_type || 'express'),
    };
    await upsertPaymentAccount(userId, row);
    const updated = await getPaymentAccount(userId);
    return { ok: true, account: updated };
  } catch (e: any) {
    if (isNoSuchAccountError(e)) {
      // Deleted account, revoked access, or the other test/live key. Keep the id (no silent unlink).
      await markConnectAccountUnreachable(userId, existing.stripe_account_id, 'status_sync');
      return { ok: true, account: await getPaymentAccount(userId) };
    }
    return { ok: false, account: existing, error: e?.message || 'Could not sync Stripe account' };
  }
}

/**
 * Is this owner's connected account able to take card payments?
 * Uses stored flags first; when they say "not ready", re-checks Stripe live
 * (there may be no account.updated webhook yet, or it may be delayed).
 */
export async function ensureConnectReady(ownerUserId: string): Promise<{
  ready: boolean;
  accountId: string | null;
}> {
  let account = await getPaymentAccount(ownerUserId);
  if (account?.stripe_account_id && account.charges_enabled) {
    return { ready: true, accountId: account.stripe_account_id };
  }
  if (account?.stripe_account_id) {
    const synced = await syncConnectAccountStatus(ownerUserId);
    if (synced.account) account = synced.account;
  }
  const accountId = account?.stripe_account_id || null;
  return { ready: !!(accountId && account?.charges_enabled), accountId };
}

/** Webhook: update payment_accounts from a Stripe Account object (account.updated). */
export async function updatePaymentAccountFromStripe(acct: Stripe.Account): Promise<{
  ok: boolean;
  matched: boolean;
  error?: string;
}> {
  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, matched: false, error: 'Missing SUPABASE_SERVICE_ROLE_KEY' };
  const { data, error } = await admin
    .from('payment_accounts')
    .update({
      charges_enabled: !!acct.charges_enabled,
      payouts_enabled: !!acct.payouts_enabled,
      details_submitted: !!acct.details_submitted,
      account_type: accountTypeFrom(acct),
      updated_at: new Date().toISOString(),
    })
    .eq('stripe_account_id', acct.id)
    .select('user_id');
  if (error) return { ok: false, matched: false, error: error.message };
  return { ok: true, matched: Array.isArray(data) && data.length > 0 };
}

/** Express dashboard login link so a contractor can see payouts and change their bank. */
export async function createConnectDashboardLink(ownerUserId: string): Promise<{
  ok: boolean;
  url?: string;
  error?: string;
}> {
  const stripe = getStripe();
  if (!stripe) return { ok: false, error: 'Stripe is not configured (STRIPE_SECRET_KEY).' };
  const account = await getPaymentAccount(ownerUserId);
  if (!account?.stripe_account_id) {
    return { ok: false, error: 'Connect Stripe first (Profile → Payments → Connect Stripe).' };
  }
  if (account.account_type && account.account_type !== 'express') {
    return { ok: true, url: 'https://dashboard.stripe.com/' };
  }
  try {
    const link = await stripe.accounts.createLoginLink(account.stripe_account_id);
    return { ok: true, url: link.url };
  } catch (e: unknown) {
    if (isNoSuchAccountError(e)) {
      await markConnectAccountUnreachable(ownerUserId, account.stripe_account_id, 'dashboard_link');
      return { ok: false, error: 'Your Stripe account was not found. Tap Connect Stripe to set it up again.' };
    }
    return {
      ok: false,
      error:
        (e as Error)?.message ||
        'Could not open the Stripe dashboard. Finish Stripe onboarding first, then try again.',
    };
  }
}

export async function createConnectOnboardingLink(
  userId: string,
  email: string | undefined,
  requestUrl: string
): Promise<{ ok: boolean; url?: string; error?: string }> {
  const stripe = getStripe();
  if (!stripe) return { ok: false, error: 'Stripe is not configured (STRIPE_SECRET_KEY).' };

  const appUrl = getAppUrl(requestUrl);
  let accountId = (await getPaymentAccount(userId))?.stripe_account_id || null;
  let staleAccountId: string | null = null;

  // Reuse the existing account (abandoned onboarding resumes with a fresh link),
  // but recreate it if Stripe no longer knows it (deleted, or test/live key mismatch).
  if (accountId) {
    try {
      await stripe.accounts.retrieve(accountId);
    } catch (e: unknown) {
      if (isNoSuchAccountError(e)) {
        // Owner explicitly tapped Connect Stripe: a new account will replace this one (logged in upsert).
        console.warn('Stored Connect account missing in Stripe; creating a new one', { userId, staleAccountId: accountId });
        staleAccountId = accountId;
        accountId = null;
      } else {
        console.error('Connect account retrieve:', e);
        return { ok: false, error: (e as Error)?.message || 'Could not load your Stripe account.' };
      }
    }
  }

  if (!accountId) {
    try {
      const account = await stripe.accounts.create({
        controller: CONNECT_ACCOUNT_CONTROLLER,
        email: email || undefined,
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: {
          supabase_user_id: userId,
          purpose: 'job_payments',
          ...(staleAccountId ? { replaced_account_id: staleAccountId } : {}),
        },
      }, { apiVersion: CONNECT_ACCOUNT_CREATE_API_VERSION });
      accountId = account.id;
      await upsertPaymentAccount(
        userId,
        {
          stripe_account_id: accountId,
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: false,
          account_type: 'express',
        },
        'onboarding_replace'
      );
    } catch (e: any) {
      console.error('Connect account create:', e);
      return {
        ok: false,
        error:
          e?.message ||
          'Could not create Stripe Connect account. Enable Connect in Stripe Dashboard → Connect.',
      };
    }
  }

  try {
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${appUrl}/?stripe_connect=refresh`,
      return_url: `${appUrl}/?stripe_connect=return`,
      type: 'account_onboarding',
    });
    return { ok: true, url: link.url };
  } catch (e: any) {
    console.error('Connect account link:', e);
    return {
      ok: false,
      error: e?.message || 'Could not start Stripe onboarding.',
    };
  }
}

export type JobCheckoutInput = {
  ownerUserId: string;
  amount: number;
  invoiceId: string;
  invoiceNumber: string;
  documentType: string;
  jobName?: string;
  clientEmail?: string;
  requestUrl: string;
  /** Optional return URLs (e.g. client approve page) */
  successUrl?: string;
  cancelUrl?: string;
  /** deposit | balance | invoice */
  paymentKind?: string;
  /**
   * Pass Stripe card processing fee to the payee as a separate line item.
   * Default true. Fee shown clearly on Checkout.
   */
  passProcessingFee?: boolean;
  /** Fee % (default 2.9 Stripe US card). Contractor profile may pass 3 etc. */
  feePercentRate?: number;
  /** Fixed fee dollars (default $0.30) */
  feeFixedUsd?: number;
  /**
   * card — credit/debit only (card fee may be added).
   * bank — US bank transfer, invoice amount only.
   * auto — Stripe chooses (card, wallets, bank) with no extra fee line.
   */
  checkoutMethod?: 'card' | 'bank' | 'auto';
};

/**
 * Create Stripe Checkout for a job invoice on the owner's connected account (direct charge).
 * Returns code card_payments_not_set_up when the owner has not finished Stripe Connect.
 */
export async function createJobCheckoutSession(
  input: JobCheckoutInput
): Promise<{
  ok: boolean;
  url?: string;
  sessionId?: string;
  mode?: string;
  error?: string;
  /** card_payments_not_set_up when the owner has not finished Stripe Connect */
  code?: string;
  stripeMode?: string;
  baseAmount?: number;
  feeAmount?: number;
  totalCharged?: number;
}> {
  const stripe = getStripe();
  if (!stripe) {
    return { ok: false, error: 'Stripe is not configured (STRIPE_SECRET_KEY).' };
  }

  const baseAmount = Math.max(0, Number(input.amount) || 0);
  if (baseAmount < 0.5) {
    return { ok: false, error: 'Amount must be at least $0.50.' };
  }

  const passFee =
    input.passProcessingFee !== undefined
      ? input.passProcessingFee
      : shouldPassProcessingFeeToPayee();
  // Fee is only for Stripe credit/debit card checkout, not ACH or other methods.
  const feeBreakdown = passFee
    ? computeStripeCardFee(baseAmount, {
        method: 'stripe',
        chargeFees: true,
        percentRate:
          input.feePercentRate != null && input.feePercentRate > 0
            ? input.feePercentRate
            : undefined,
        fixedFee: input.feeFixedUsd,
      })
    : null;
  const chargeTotal = feeBreakdown ? feeBreakdown.totalAmount : baseAmount;
  const cents = Math.round(baseAmount * 100);
  const feeCents = feeBreakdown ? Math.round(feeBreakdown.feeAmount * 100) : 0;

  if (Math.round(chargeTotal * 100) < 50) {
    return { ok: false, error: 'Amount must be at least $0.50.' };
  }

  const appUrl = getAppUrl(input.requestUrl);
  // Contractor money must only ever land on the contractor's own connected account.
  const { ready: canChargeConnected, accountId: connectedId } = await ensureConnectReady(
    input.ownerUserId
  );
  if (!canChargeConnected || !connectedId) {
    return { ok: false, code: CARD_PAYMENTS_NOT_SET_UP_CODE, error: CARD_PAYMENTS_NOT_SET_UP };
  }
  const stripeMode = getStripeMode();

  const kind = (input.paymentKind || 'payment').slice(0, 40);
  const metadata: Record<string, string> = {
    purpose: 'job_payment',
    payment_kind: kind,
    supabase_user_id: input.ownerUserId,
    invoice_id: input.invoiceId,
    invoice_number: input.invoiceNumber,
    document_type: input.documentType || 'invoice',
    job_name: (input.jobName || '').slice(0, 200),
    base_amount: baseAmount.toFixed(2),
    fee_amount: feeBreakdown ? feeBreakdown.feeAmount.toFixed(2) : '0',
    total_charged: chargeTotal.toFixed(2),
    stripe_mode: stripeMode,
  };

  const kindLabel =
    kind === 'deposit' ? 'Deposit' : kind === 'balance' ? 'Balance' : 'Payment';
  const productName = `${kindLabel} — ${input.documentType === 'invoice' ? 'Invoice' : 'Estimate'} ${input.invoiceNumber}`.slice(
    0,
    120
  );
  const description = (input.jobName || productName).slice(0, 200);

  const defaultSuccess = `${appUrl}/?job_paid=1&invoice=${encodeURIComponent(input.invoiceId)}`;
  const defaultCancel = `${appUrl}/?job_paid=0&invoice=${encodeURIComponent(input.invoiceId)}`;

  const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [
    {
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: cents,
        product_data: {
          name: productName,
          description,
        },
      },
    },
  ];

  if (feeBreakdown && feeCents > 0) {
    line_items.push({
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: feeCents,
        product_data: {
          name: feeBreakdown.feeLabel,
          description: feeBreakdown.feeDescription.slice(0, 200),
        },
      },
    });
  }

  /**
   * Card fee stays on credit/debit checkout only.
   * Bank transfer is a separate session at the invoice amount.
   * With the fee off, Stripe can offer card, wallets, and bank together.
   */
  const checkoutMethod: 'card' | 'bank' | 'auto' =
    input.checkoutMethod ||
    (passFee && feeBreakdown && feeBreakdown.feeAmount > 0 ? 'card' : 'auto');
  const bankOnly = checkoutMethod === 'bank';
  const cardOnly = checkoutMethod === 'card';
  const sessionParams: Record<string, unknown> = {
    mode: 'payment',
    line_items: bankOnly ? line_items.filter((_, i) => i === 0) : line_items,
    success_url: input.successUrl || defaultSuccess,
    cancel_url: input.cancelUrl || defaultCancel,
    metadata: bankOnly
      ? { ...metadata, fee_amount: '0', total_charged: baseAmount.toFixed(2), payment_kind: kind }
      : metadata,
    payment_intent_data: {
      metadata: bankOnly
        ? { ...metadata, fee_amount: '0', total_charged: baseAmount.toFixed(2) }
        : metadata,
    },
    ...(cardOnly
      ? { payment_method_types: ['card'] }
      : bankOnly
        ? { payment_method_types: ['us_bank_account'] }
        : {
            automatic_payment_methods: {
              enabled: true,
              allow_redirects: 'always',
            },
          }),
    // Guest checkout. Hide Stripe Link so the client is not asked to create an account.
    wallet_options: {
      link: { display: 'never' },
    },
    // Auto-expire so a Checkout tab left open after the deposit is paid cannot be completed later.
    expires_at: jobCheckoutExpiresAt(),
  };

  if (input.clientEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.clientEmail)) {
    sessionParams.customer_email = input.clientEmail;
  }

  const createSession = async (params: Record<string, unknown>, opts?: Stripe.RequestOptions) => {
    try {
      return await stripe.checkout.sessions.create(
        params as Stripe.Checkout.SessionCreateParams,
        opts
      );
    } catch (e: any) {
      const msg = String(e?.message || '');
      if (/wallet_options/i.test(msg)) {
        const { wallet_options: _ignored, ...withoutLink } = params;
        return await stripe.checkout.sessions.create(
          withoutLink as Stripe.Checkout.SessionCreateParams,
          opts
        );
      }
      // A card-only list can be rejected. Retry normal Checkout so the client can still pay.
      if (cardOnly && /payment_method|payment method/i.test(msg)) {
        const autoCard = {
          ...params,
          payment_method_types: undefined,
          automatic_payment_methods: {
            enabled: true,
            allow_redirects: 'always',
          },
        };
        return await stripe.checkout.sessions.create(
          autoCard as Stripe.Checkout.SessionCreateParams,
          opts
        );
      }
      // Bank-only failure should stay bank-only. The caller shows a clear message.
      if (bankOnly) throw e;
      // Fallback chain: card + ACH → card only
      if (/automatic_payment_methods|payment_method/i.test(msg)) {
        try {
          const withTypes = {
            ...params,
            automatic_payment_methods: undefined,
            payment_method_types: ['card', 'us_bank_account'],
          };
          return await stripe.checkout.sessions.create(
            withTypes as Stripe.Checkout.SessionCreateParams,
            opts
          );
        } catch (e2: any) {
          const msg2 = String(e2?.message || '');
          if (/us_bank_account|bank.account|payment_method_types/i.test(msg2)) {
            const cardOnly = {
              ...params,
              automatic_payment_methods: undefined,
              payment_method_types: ['card'],
            };
            return await stripe.checkout.sessions.create(
              cardOnly as Stripe.Checkout.SessionCreateParams,
              opts
            );
          }
          throw e2;
        }
      }
      if (/us_bank_account|bank.account|payment_method_types/i.test(msg)) {
        const cardOnly = {
          ...params,
          automatic_payment_methods: undefined,
          payment_method_types: ['card'],
        };
        return await stripe.checkout.sessions.create(
          cardOnly as Stripe.Checkout.SessionCreateParams,
          opts
        );
      }
      throw e;
    }
  };

  try {
    // Direct charge on the contractor's connected account → money goes to the contractor.
    // There is deliberately no platform fallback: contractor money never settles to EstimateAce.
    const session = await createSession(sessionParams, {
      stripeAccount: connectedId,
    });
    if (!session.url) return { ok: false, error: 'Stripe did not return a checkout URL.' };
    try {
      await expireOpenJobCheckoutSessions({
        invoiceId: input.invoiceId,
        stripeAccount: connectedId,
        exceptSessionId: session.id,
      });
    } catch (e: unknown) {
      console.warn('expire prior job checkouts:', (e as Error)?.message || e);
    }
    return {
      ok: true,
      url: session.url,
      sessionId: session.id,
      mode: 'connect',
      stripeMode,
      baseAmount,
      feeAmount: feeBreakdown?.feeAmount ?? 0,
      totalCharged: chargeTotal,
    };
  } catch (e: any) {
    console.error('createJobCheckoutSession:', e);
    if (bankOnly) {
      return {
        ok: false,
        error:
          'Bank transfer is not available on this payment. Use a credit or debit card, Venmo, PayPal, Zelle, or mail a check.',
      };
    }
    return {
      ok: false,
      error:
        e?.message ||
        'Could not create Stripe Checkout. Finish Stripe Connect under Profile → Payments, or check Stripe keys.',
    };
  }
}

const RECORDED_FLAG = 'estimateace_recorded';

/** profile key holding the Checkout Sessions already applied to this document. */
export const JOB_PAYMENTS_PROFILE_KEY = '_stripePayments';

export type RecordedJobPayment = {
  /** Checkout Session id (cs_...) */
  id: string;
  paymentIntent?: string | null;
  kind: string;
  amount: number;
  at: string;
};

export function recordedJobPayments(profile: unknown): RecordedJobPayment[] {
  const p = profile && typeof profile === 'object' ? (profile as Record<string, unknown>) : {};
  const list = p[JOB_PAYMENTS_PROFILE_KEY];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is RecordedJobPayment => !!x && typeof x === 'object' && typeof (x as RecordedJobPayment).id === 'string'
  );
}

export type JobPaymentPlan =
  | { duplicate: true }
  | {
      duplicate: false;
      patch: {
        paymentStatus: 'paid' | 'pending';
        amountPaid: number;
        paymentMethod: string;
        profile: Record<string, unknown>;
        updated_at: string;
      };
      amount: number;
      paidTotal: number;
      grandTotal: number;
      balanceDue: number;
      fullyPaid: boolean;
      kind: string;
    };

/**
 * Pure: what a successful job Checkout does to the document row.
 * Only the payment columns and the profile's payment list change; every other column is left
 * alone (the old whole-row upsert could write stale values back, or create a stub row).
 * A session already in the list is a duplicate (webhook retry, or the return page and the
 * webhook both reporting the same payment).
 */
export function planJobPaymentRecord(
  row: Record<string, unknown>,
  payment: { sessionId: string; paymentIntentId?: string | null; kind: string; amount: number | null },
  grandTotal: number,
  now: Date = new Date()
): JobPaymentPlan {
  const profile = (row?.profile && typeof row.profile === 'object' ? row.profile : {}) as Record<string, unknown>;
  const already = recordedJobPayments(profile);
  const pi = payment.paymentIntentId || null;
  if (already.some((p) => p.id === payment.sessionId || (pi && p.paymentIntent === pi))) {
    return { duplicate: true };
  }
  const previousPaid = Number(row?.amountPaid ?? row?.amountpaid ?? 0) || 0;
  const amount = payment.amount != null && Number.isFinite(payment.amount) ? Math.max(0, payment.amount) : 0;
  const paidTotal = Math.round((previousPaid + amount) * 100) / 100;
  const kind = String(payment.kind || 'payment').toLowerCase();
  // Deposit / partial payments must NOT mark the document fully paid (that archives
  // estimates out of the active list while balance is still owed).
  const fullyPaid = grandTotal > 0.009 ? paidTotal >= grandTotal - 0.009 : kind !== 'deposit';
  const at = now.toISOString();
  return {
    duplicate: false,
    patch: {
      paymentStatus: fullyPaid ? 'paid' : 'pending',
      amountPaid: paidTotal,
      paymentMethod: 'Stripe',
      profile: {
        ...profile,
        [JOB_PAYMENTS_PROFILE_KEY]: [
          ...already,
          { id: payment.sessionId, paymentIntent: pi, kind, amount, at },
        ].slice(-50),
      },
      updated_at: at,
    },
    amount,
    paidTotal,
    grandTotal,
    balanceDue: Math.max(0, Math.round((grandTotal - paidTotal) * 100) / 100),
    fullyPaid,
    kind,
  };
}

/**
 * Has this Checkout's payment already been applied to the document?
 * The flag lives on the PaymentIntent metadata (on the connected account for direct charges),
 * so retried / duplicate webhook deliveries do not add the amount twice.
 */
async function getJobPaymentIntent(
  session: Stripe.Checkout.Session,
  opts?: Stripe.RequestOptions
): Promise<Stripe.PaymentIntent | null> {
  const stripe = getStripe();
  const piRef = session.payment_intent;
  if (!stripe || !piRef) return null;
  if (typeof piRef !== 'string') return piRef;
  try {
    return await stripe.paymentIntents.retrieve(piRef, undefined, opts);
  } catch (e: unknown) {
    console.warn('job pay: could not load PaymentIntent', piRef, (e as Error)?.message);
    return null;
  }
}

function money2(n: number): string {
  return `$${(Number(n) || 0).toFixed(2)}`;
}

/** Email the contractor (account owner) that a client paid through Stripe. Never throws. */
export async function notifyContractorJobPayment(input: {
  ownerUserId: string;
  sessionId: string;
  documentId: string;
  invoiceNumber: string;
  documentType: string;
  jobName: string;
  kind: string;
  amount: number;
  paidTotal: number;
  balanceDue: number;
  fullyPaid: boolean;
  /** Set when this charge arrived after the estimate deposit was already covered. Do not auto-refund. */
  overpayment?: {
    reason: string;
    amountPaidBefore: number;
    depositDue: number;
    excess: number;
  } | null;
}): Promise<{ ok: boolean; error?: string; to?: string; adminTo?: string }> {
  try {
    const admin = getSupabaseAdmin();
    if (!admin) return { ok: false, error: 'No admin client' };
    const { data: settingsRow } = await admin
      .from('estimates')
      .select('profile')
      .eq('id', `SETTINGS-${input.ownerUserId}`)
      .maybeSingle();
    const sp = ((settingsRow as { profile?: Record<string, unknown> } | null)?.profile || {}) as Record<
      string,
      unknown
    >;
    let to = String(sp.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      const { data: authUser } = await admin.auth.admin.getUserById(input.ownerUserId);
      to = String(authUser?.user?.email || '').trim();
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      console.warn('job pay notify: no contractor email on file', { owner: input.ownerUserId });
      return { ok: false, error: 'No contractor email' };
    }
    const docLabel = input.documentType === 'invoice' ? 'Invoice' : 'Estimate';
    const what =
      input.kind === 'deposit' ? 'Deposit' : input.kind === 'balance' ? 'Balance payment' : 'Payment';
    const job = input.jobName.trim();
    const overpay = input.overpayment;
    const subject = (
      overpay
        ? `Extra payment received (deposit already paid): ${money2(input.amount)} — ${docLabel} ${input.invoiceNumber}${
            job ? ` (${job})` : ''
          }`
        : `${what} received: ${money2(input.amount)} — ${docLabel} ${input.invoiceNumber}${
            job ? ` (${job})` : ''
          }`
    ).slice(0, 200);
    const overpayLines = overpay
      ? [
          `This card payment was collected after the estimate deposit was already covered (or it is more than the remaining deposit).`,
          `It has been recorded on the document. EstimateAce did not automatically refund it.`,
          `Review the payment in your Stripe account if you need to refund the client.`,
          ``,
          `Amount already paid before this charge: ${money2(overpay.amountPaidBefore)}`,
          `Deposit for this estimate: ${money2(overpay.depositDue)}`,
          `This charge: ${money2(input.amount)}`,
          `Amount above the remaining deposit: ${money2(overpay.excess)}`,
          ``,
        ]
      : [];
    const text = [
      `Your client paid ${money2(input.amount)} by card / bank through Stripe.`,
      ``,
      ...overpayLines,
      `${docLabel}: ${input.invoiceNumber}`,
      job ? `Job: ${job}` : '',
      `Payment: ${what}`,
      `Paid so far: ${money2(input.paidTotal)}`,
      input.fullyPaid ? `Balance due: $0.00 (paid in full)` : `Balance due: ${money2(input.balanceDue)}`,
      ``,
      `The money goes to your Stripe account. Open EstimateAce to see the updated amount due.`,
    ]
      .filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''))
      .join('\n');
    const { sendEmailNotification } = await import('@/lib/notifications');
    const from = (process.env.NOTIFICATION_FROM_EMAIL || '').trim() || 'EstimateAce <notifications@estimateace.com>';
    const sent = await sendEmailNotification(to, subject, text, {
      from,
      // Webhook + return page can both record the same payment: one email per session.
      idempotencyKey: `job-paid:${input.sessionId}`.slice(0, 200),
    });
    if (!sent.ok) console.warn('job pay notify email:', sent.error);
    let adminTo: string | undefined;
    if (overpay) {
      const adminSubject = `FYI: ${subject}`.slice(0, 200);
      const adminText = [
        `An extra deposit payment was recorded on a contractor's estimate.`,
        `EstimateAce recorded it and did not automatically refund it.`,
        ``,
        text,
        ``,
        `Contractor user: ${input.ownerUserId}`,
        `Document id: ${input.documentId}`,
        `Checkout session: ${input.sessionId}`,
        `Reason: ${overpay.reason}`,
      ].join('\n');
      const adminSent = await sendEmailNotification(JOB_PAYMENT_OVERPAY_ADMIN_EMAIL, adminSubject, adminText, {
        from,
        idempotencyKey: `job-paid-overpay-admin:${input.sessionId}`.slice(0, 200),
      });
      if (!adminSent.ok) console.warn('job pay overpay admin email:', adminSent.error);
      else adminTo = JOB_PAYMENT_OVERPAY_ADMIN_EMAIL;
    }
    return { ok: sent.ok, error: sent.error, to, adminTo };
  } catch (e: unknown) {
    console.warn('job pay notify:', (e as Error)?.message || e);
    return { ok: false, error: (e as Error)?.message || 'notify failed' };
  }
}

export type MarkJobPaidResult = {
  ok: boolean;
  error?: string;
  duplicate?: boolean;
  amountPaid?: number;
  balanceDue?: number;
  paymentStatus?: 'paid' | 'pending';
  /** Temporary failure: the webhook should answer 500 so Stripe retries. */
  retry?: boolean;
};

/**
 * Mark estimate/invoice paid after a successful job Checkout (service role). Idempotent.
 * Called by the Connect webhook and by the client's return page (/api/client/checkout/confirm),
 * so the amount due updates even when the webhook is late or not delivered. Emails the
 * contractor the first time a payment is recorded.
 */
export async function markDocumentPaidFromJobCheckout(
  session: Stripe.Checkout.Session,
  options?: { stripeAccount?: string | null; source?: 'webhook' | 'return' }
): Promise<MarkJobPaidResult> {
  const reqOpts: Stripe.RequestOptions | undefined = options?.stripeAccount
    ? { stripeAccount: options.stripeAccount }
    : undefined;
  if (session.metadata?.purpose !== 'job_payment') {
    return { ok: false, error: 'Not a job payment session' };
  }
  if (session.payment_status && session.payment_status !== 'paid') {
    return { ok: false, error: `Payment status: ${session.payment_status}` };
  }

  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, error: 'No admin client', retry: true };

  const paymentIntent = await getJobPaymentIntent(session, reqOpts);
  if (paymentIntent?.metadata?.[RECORDED_FLAG] === '1') {
    return { ok: true, duplicate: true };
  }

  const invoiceId = String(session.metadata?.invoice_id || '').trim();
  const ownerId = String(session.metadata?.supabase_user_id || '').trim();
  if (!invoiceId || !ownerId) {
    return { ok: false, error: 'Missing invoice_id or user in metadata' };
  }

  // Prefer base job amount (exclude card fee line) so invoice balance is correct
  const baseFromMeta = Number(session.metadata?.base_amount);
  const amountTotal = session.amount_total != null ? session.amount_total / 100 : null;
  const jobPaidAmount =
    Number.isFinite(baseFromMeta) && baseFromMeta > 0
      ? baseFromMeta
      : amountTotal != null
        ? amountTotal
        : null;
  const paymentKind = String(session.metadata?.payment_kind || '').toLowerCase();
  const { computeDocumentGrandTotal } = await import('@/lib/document-totals');

  // Write only the payment fields, and only if the row has not changed since it was read
  // (compare-and-set on updated_at). A concurrent save / second report re-reads and retries.
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: row, error: fetchErr } = await admin
      .from('estimates')
      .select('*')
      .eq('id', invoiceId)
      .eq('user_id', ownerId)
      .maybeSingle();
    if (fetchErr) {
      console.error('job pay fetch:', fetchErr);
      return { ok: false, error: fetchErr.message, retry: true };
    }
    if (!row) {
      console.error('job pay: document not found', { invoiceId, owner: ownerId, session: session.id });
      return { ok: false, error: 'Document not found' };
    }
    const r = row as Record<string, unknown>;
    // Same grand total as approve page / checkout (discount; no labor double-count).
    const grandTotal = computeDocumentGrandTotal(r);
    const profile = (r.profile && typeof r.profile === 'object' ? r.profile : {}) as Record<string, unknown>;
    const overpay = detectDepositOverpayment({
      documentType: String(r.documentType ?? r.documenttype ?? session.metadata?.document_type ?? 'estimate'),
      grandTotal,
      amountPaidBefore: Number(r.amountPaid ?? r.amountpaid ?? 0) || 0,
      paymentKind,
      paymentAmount: jobPaidAmount ?? 0,
      depositPercent: Number(profile.depositPercentage) || 0,
      showDepositOnApproval: profile.showDepositOnApproval !== false,
      depositMinimumAmount: Math.max(0, Number(profile.depositMinimumAmount) || 0),
    });
    const plan = planJobPaymentRecord(
      r,
      { sessionId: session.id, paymentIntentId: paymentIntent?.id || null, kind: paymentKind, amount: jobPaidAmount },
      grandTotal
    );
    if (!plan.duplicate && overpay.overpayment) {
      // Record the charge (already collected). Flag it. Do not auto-refund.
      const payments = (plan.patch.profile as Record<string, unknown>)[JOB_PAYMENTS_PROFILE_KEY];
      if (Array.isArray(payments) && payments.length) {
        const last = payments[payments.length - 1] as Record<string, unknown>;
        if (last && last.id === session.id) {
          last.overpayment = true;
          last.overpaymentReason = overpay.reason;
          last.excess = overpay.excess;
        }
      }
      console.warn('job pay: deposit overpayment recorded (no auto-refund)', {
        invoiceId,
        session: session.id,
        reason: overpay.reason,
        excess: overpay.excess,
      });
    }
    if (plan.duplicate) {
      return {
        ok: true,
        duplicate: true,
        amountPaid: Number(r.amountPaid ?? r.amountpaid ?? 0) || 0,
      };
    }

    let q = admin.from('estimates').update(plan.patch).eq('id', invoiceId).eq('user_id', ownerId);
    const prevUpdated = r.updated_at;
    if (prevUpdated) q = q.eq('updated_at', prevUpdated as string);
    const { data: written, error } = await q.select('id');
    if (error) {
      console.error('job pay mark paid:', error);
      return { ok: false, error: error.message, retry: true };
    }
    if (!Array.isArray(written) || written.length === 0) {
      // Row changed between read and write — read again.
      continue;
    }

    if (paymentIntent) {
      try {
        const stripe = getStripe();
        await stripe?.paymentIntents.update(
          paymentIntent.id,
          { metadata: { [RECORDED_FLAG]: '1' } },
          reqOpts
        );
      } catch (e: unknown) {
        console.warn('job pay: could not flag PaymentIntent as recorded', (e as Error)?.message);
      }
    }

    console.info('job pay recorded', {
      invoiceId,
      session: session.id,
      source: options?.source || 'webhook',
      kind: plan.kind,
      amount: plan.amount,
      paidTotal: plan.paidTotal,
    });

    await notifyContractorJobPayment({
      ownerUserId: ownerId,
      sessionId: session.id,
      documentId: invoiceId,
      invoiceNumber: String(r.invoiceNumber ?? r.invoicenumber ?? invoiceId),
      documentType: String(r.documentType ?? r.documenttype ?? session.metadata?.document_type ?? 'estimate'),
      jobName: String(r.jobName ?? r.jobname ?? session.metadata?.job_name ?? ''),
      kind: plan.kind,
      amount: plan.amount,
      paidTotal: plan.paidTotal,
      balanceDue: plan.balanceDue,
      fullyPaid: plan.fullyPaid,
      overpayment: overpay.overpayment
        ? {
            reason: overpay.reason || 'deposit_already_covered',
            amountPaidBefore: overpay.amountPaidBefore,
            depositDue: overpay.depositDue,
            excess: overpay.excess,
          }
        : null,
    });
    if (options?.stripeAccount) {
      try {
        await expireOpenJobCheckoutSessions({
          invoiceId,
          stripeAccount: options.stripeAccount,
          exceptSessionId: session.id,
        });
      } catch (e: unknown) {
        console.warn('expire leftover job checkouts after payment:', (e as Error)?.message || e);
      }
    }

    return {
      ok: true,
      amountPaid: plan.paidTotal,
      balanceDue: plan.balanceDue,
      paymentStatus: plan.patch.paymentStatus,
    };
  }
  return { ok: false, error: 'Document kept changing; payment not recorded yet (will retry)', retry: true };
}

/**
 * Crew members act inside their owner's workspace. Payments (Connect account, status,
 * dashboard) always belong to the owner; crew can view status but not change it.
 */
export async function resolveWorkspaceOwner(userId: string): Promise<{
  ownerUserId: string;
  isCrew: boolean;
}> {
  const { resolveWorkspace } = await import('@/lib/workspace');
  const ws = await resolveWorkspace(userId);
  // Inactive crew stay "crew" (no payment changes) but never see the owner's account.
  if (!ws.ok) return { ownerUserId: userId, isCrew: true };
  return { ownerUserId: ws.ownerUserId, isCrew: ws.isCrew };
}
