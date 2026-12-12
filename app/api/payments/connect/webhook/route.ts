import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe } from '@/lib/stripe-server';
import { handleDisputeEvent } from '@/lib/stripe-disputes';
import {
  clearPaymentAccountOnDeauthorize,
  markDocumentPaidFromJobCheckout,
  updatePaymentAccountFromStripe,
} from '@/lib/job-payments';
import {
  getRecurringPlan,
  markRecurringActiveFromCheckout,
  nextStatusAfterInvoiceEvent,
  updateRecurringPlan,
} from '@/lib/recurring-services';
import { verifyConnectEventOwner } from '@/lib/connect-account-guard';
import { constructConnectWebhookEvent, connectWebhookSecrets } from '@/lib/stripe-connect-webhook';

export const runtime = 'nodejs';

/**
 * Stripe Connect webhook — events that happen ON contractors' connected accounts.
 *
 * In Stripe: Developers → Webhooks → Add endpoint → "Events on Connected accounts"
 *   URL: https://app.estimateace.com/api/payments/connect/webhook
 *   Events: account.updated, account.application.deauthorized, checkout.session.completed,
 *           checkout.session.async_payment_succeeded, invoice.paid,
 *           invoice.payment_failed, customer.subscription.updated,
 *           customer.subscription.deleted, charge.dispute.created,
 *           charge.dispute.closed
 * Signing secrets (try each one that is set; accept the first that verifies):
 *   STRIPE_CONNECT_WEBHOOK_SECRET — existing endpoint (may be "Your account")
 *   STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET — optional second endpoint for
 *     "Events on Connected accounts" (Stripe cannot switch an existing endpoint).
 * 503 only when neither secret is set. Separate from STRIPE_WEBHOOK_SECRET
 * on /api/billing/webhook (EstimateAce's own subscriptions, crew, receptionist).
 * Every handler here is safe to receive more than once.
 */
export async function POST(request: NextRequest) {
  const stripe = getStripe();
  // 503 only when Stripe is missing or neither signing secret is set.
  if (!stripe || connectWebhookSecrets().length === 0) {
    return NextResponse.json({ error: 'Connect webhook not configured' }, { status: 503 });
  }

  const body = await request.text();
  const sig = request.headers.get('stripe-signature');
  if (!sig) {
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
  }

  const verified = constructConnectWebhookEvent(stripe, body, sig);
  if (!verified.ok) {
    if (verified.reason === 'not_configured') {
      return NextResponse.json({ error: 'Connect webhook not configured' }, { status: 503 });
    }
    console.error('connect webhook signature:', verified.error);
    return NextResponse.json({ error: `Webhook Error: ${verified.error}` }, { status: 400 });
  }
  const event = verified.event;

  const connectedAccount = event.account || null;
  // One line per delivery so Vercel runtime logs show what Stripe sent (no payload / PII).
  console.info('connect webhook event', { id: event.id, type: event.type, account: connectedAccount });
  const reqOpts: Stripe.RequestOptions | undefined = connectedAccount
    ? { stripeAccount: connectedAccount }
    : undefined;

  try {
    switch (event.type) {
      case 'account.updated': {
        const acct = event.data.object as Stripe.Account;
        const result = await updatePaymentAccountFromStripe(acct);
        if (!result.ok) console.error('connect webhook account.updated:', result.error);
        else if (!result.matched) console.warn('connect webhook: no payment_accounts row for', acct.id);
        break;
      }

      case 'account.application.deauthorized': {
        // The contractor disconnected EstimateAce in Stripe — the only time a linked id may be cleared.
        if (connectedAccount) {
          const result = await clearPaymentAccountOnDeauthorize(connectedAccount);
          if (!result.ok) console.error('connect webhook deauthorized:', result.error);
          else console.warn('connect webhook: account deauthorized', { account: connectedAccount, matched: result.matched });
        }
        break;
      }

      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.purpose === 'job_payment') {
          // ACH: completed fires with payment_status "unpaid"; the async_payment_succeeded
          // event marks it paid later.
          if (session.payment_status !== 'paid') {
            console.info('connect webhook: job payment not paid yet', {
              eventId: event.id,
              type: event.type,
              payment_status: session.payment_status,
            });
            break;
          }
          if (!(await eventIsFromOwnersAccount(event, session.metadata?.supabase_user_id, 'job_payment'))) {
            break;
          }
          const r = await markDocumentPaidFromJobCheckout(session, {
            stripeAccount: connectedAccount,
            source: 'webhook',
          });
          if (!r.ok) {
            console.error('connect webhook job payment:', r.error);
            // Temporary failure (DB read/write, concurrent edit): 500 so Stripe retries.
            if (r.retry) throw new Error(`job payment not recorded: ${r.error}`);
          }
          break;
        }
        if (
          session.metadata?.purpose === 'client_recurring_subscription' &&
          event.type === 'checkout.session.completed'
        ) {
          if (
            !(await eventIsFromOwnersAccount(
              event,
              session.metadata?.supabase_user_id,
              'client_recurring_checkout'
            ))
          ) {
            break;
          }
          const r = await markRecurringActiveFromCheckout(session);
          if (!r.ok) console.error('connect webhook client recurring:', r.error);
        }
        break;
      }

      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = invoiceSubscriptionId(invoice);
        if (!subId) break;
        const sub = await stripe.subscriptions.retrieve(subId, undefined, reqOpts);
        const ids = recurringIds(sub);
        if (!ids) break;
        if (!(await eventIsFromOwnersAccount(event, ids.ownerId, 'recurring_invoice'))) break;
        // Never resurrect a paused / canceled / not-yet-subscribed plan from an invoice event.
        const current = await getRecurringPlan(ids.ownerId, ids.planId);
        const stateAfterInvoice = nextStatusAfterInvoiceEvent(event.type, current?.status);
        if (event.type === 'invoice.paid') {
          const paidAt = invoice.status_transitions?.paid_at
            ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
            : new Date().toISOString();
          const r = await updateRecurringPlan(ids.ownerId, ids.planId, {
            lastPaymentAt: paidAt,
            stripeSubscriptionId: sub.id,
            // Paid after a failed charge: clear "Payment past due"
            ...(stateAfterInvoice ? { status: stateAfterInvoice } : {}),
          });
          if (!r.ok) console.error('connect webhook recurring invoice.paid:', r.error);
        } else {
          console.warn('connect webhook: client recurring payment failed', ids.planId, invoice.id);
          // A late redelivery for an invoice that has since been paid must not flag the plan.
          if (stateAfterInvoice && invoice.status !== 'paid') {
            const r = await updateRecurringPlan(ids.ownerId, ids.planId, { status: stateAfterInvoice });
            if (!r.ok) {
              console.error('connect webhook recurring invoice.payment_failed:', r.error);
              // Retry: Stripe re-sends on 500 and this write is idempotent.
              throw new Error(`could not mark plan past due: ${r.error}`);
            }
          }
        }
        break;
      }

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        const ids = recurringIds(sub);
        if (!ids) break;
        if (!(await eventIsFromOwnersAccount(event, ids.ownerId, 'recurring_subscription'))) break;
        if (event.type === 'customer.subscription.deleted' || sub.status === 'canceled') {
          const plan = await getRecurringPlan(ids.ownerId, ids.planId);
          if (plan && plan.status !== 'canceled') {
            const r = await updateRecurringPlan(ids.ownerId, ids.planId, {
              status: 'canceled',
              stripeSubscriptionId: null,
            });
            if (!r.ok) console.error('connect webhook recurring canceled:', r.error);
          }
        }
        break;
      }

      case 'charge.dispute.created':
      case 'charge.dispute.closed': {
        // Record once per dispute id and alert the contractor (account owner).
        await handleDisputeEvent(stripe, event, 'connect');
        break;
      }

      default:
        break;
    }
  } catch (e) {
    console.error('connect webhook handler:', e);
    // 500 so Stripe retries; handlers are idempotent.
    return NextResponse.json({ error: 'Handler failed' }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}

/**
 * Only act on an owner's records when the event came from that owner's own connected
 * account (payment_accounts.stripe_account_id). Otherwise ignore and log — returns false.
 */
async function eventIsFromOwnersAccount(
  event: Stripe.Event,
  ownerId: string | null | undefined,
  what: string
): Promise<boolean> {
  const check = await verifyConnectEventOwner(event.account, ownerId);
  if (check.ok) return true;
  console.warn('connect webhook: ignored event not from owner\'s connected account', {
    eventId: event.id,
    type: event.type,
    what,
    account: event.account || null,
    ownerId: ownerId || null,
    reason: check.reason,
  });
  return false;
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  // Older API versions: invoice.subscription. Newer: invoice.parent.subscription_details.subscription.
  const inv = invoice as unknown as {
    subscription?: string | { id: string } | null;
    parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  };
  const ref = inv.subscription ?? inv.parent?.subscription_details?.subscription ?? null;
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id || null;
}

function recurringIds(sub: Stripe.Subscription): { ownerId: string; planId: string } | null {
  if (sub.metadata?.purpose !== 'client_recurring_subscription') return null;
  const ownerId = String(sub.metadata?.supabase_user_id || '').trim();
  const planId = String(sub.metadata?.recurring_plan_id || '').trim();
  if (!ownerId || !planId) return null;
  return { ownerId, planId };
}
