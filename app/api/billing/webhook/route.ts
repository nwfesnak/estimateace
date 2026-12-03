import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe } from '@/lib/stripe-server';
import { handleDisputeEvent } from '@/lib/stripe-disputes';
import { upsertSubscriptionFromStripe } from '@/lib/billing-sync';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { markDocumentPaidFromJobCheckout } from '@/lib/job-payments';
import { markRecurringActiveFromCheckout } from '@/lib/recurring-services';
import {
  CREW_SEAT_PURPOSE,
  isCrewSeatSubscription,
  upsertCrewSeatFromStripe,
} from '@/lib/crew-billing';
import {
  RECEPTIONIST_ADDON_PURPOSE,
  isReceptionistAddonSubscription,
  upsertReceptionistAddonFromStripe,
} from '@/lib/receptionist-billing';
import { AI_PACK_PURPOSE, grantAiPackFromCheckout } from '@/lib/ai-packs';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const stripe = getStripe();
  const secret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!stripe || !secret) {
    return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 });
  }

  const body = await request.text();
  const sig = request.headers.get('stripe-signature');
  if (!sig) {
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, secret);
  } catch (err: any) {
    console.error('webhook signature:', err?.message);
    return NextResponse.json({ error: `Webhook Error: ${err?.message}` }, { status: 400 });
  }

  // Events from contractors' connected accounts belong to /api/payments/connect/webhook.
  // Ignore them here so a mis-configured endpoint can never touch SaaS billing.
  if (event.account) {
    return NextResponse.json({ received: true, ignored: 'connected_account_event' });
  }

  try {
    switch (event.type) {
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;

        // One-time AI top-up pack — credits the allowance once per session; never touches
        // subscriptions (promo / trial users keep their free period).
        if (session.metadata?.purpose === AI_PACK_PURPOSE) {
          const pack = await grantAiPackFromCheckout(session);
          if (!pack.ok) {
            console.error('webhook ai pack:', pack.error);
            // Retryable (DB not ready / migration missing) → 500 so Stripe retries.
            if (pack.retry) throw new Error(`ai pack grant failed: ${pack.error}`);
          }
          break;
        }
        if (event.type === 'checkout.session.async_payment_succeeded') break;

        // Job / invoice payment (one-time) — does NOT touch SaaS subscriptions
        if (session.metadata?.purpose === 'job_payment') {
          const jobResult = await markDocumentPaidFromJobCheckout(session);
          if (!jobResult.ok) {
            console.error('webhook job payment:', jobResult.error);
          }
          break;
        }

        // Client recurring service (mowing, etc.) — does NOT touch SaaS
        if (session.metadata?.purpose === 'client_recurring_subscription') {
          const recResult = await markRecurringActiveFromCheckout(session);
          if (!recResult.ok) {
            console.error('webhook client recurring:', recResult.error);
          }
          break;
        }

        // Crew seat ($14.99/mo) — separate from EstimateAce SaaS plan
        if (session.metadata?.purpose === CREW_SEAT_PURPOSE) {
          if (session.subscription) {
            const subId =
              typeof session.subscription === 'string'
                ? session.subscription
                : session.subscription.id;
            const sub = await stripe.subscriptions.retrieve(subId);
            const result = await upsertCrewSeatFromStripe(sub);
            if (!result.ok) console.error('webhook crew seat:', result.error);
          }
          break;
        }

        // AI Receptionist add-on ($49.99/mo)
        if (session.metadata?.purpose === RECEPTIONIST_ADDON_PURPOSE) {
          if (session.subscription) {
            const subId =
              typeof session.subscription === 'string'
                ? session.subscription
                : session.subscription.id;
            const sub = await stripe.subscriptions.retrieve(subId);
            const result = await upsertReceptionistAddonFromStripe(
              sub,
              session.client_reference_id || session.metadata?.supabase_user_id
            );
            if (!result.ok) console.error('webhook receptionist addon:', result.error);
          }
          break;
        }

        // SaaS subscription checkout only (EstimateAce monthly/yearly)
        if (session.metadata?.saas_billing === 'false') {
          break;
        }
        const userId = (session.client_reference_id ||
          session.metadata?.supabase_user_id) as string | undefined;
        if (session.subscription) {
          const subId =
            typeof session.subscription === 'string'
              ? session.subscription
              : session.subscription.id;
          const sub = await stripe.subscriptions.retrieve(subId);
          if (sub.metadata?.purpose === 'client_recurring_subscription') {
            break;
          }
          if (isCrewSeatSubscription(sub)) {
            const result = await upsertCrewSeatFromStripe(sub);
            if (!result.ok) console.error('webhook crew seat:', result.error);
            break;
          }
          if (isReceptionistAddonSubscription(sub)) {
            const result = await upsertReceptionistAddonFromStripe(sub, userId || null);
            if (!result.ok) console.error('webhook receptionist addon:', result.error);
            break;
          }
          const result = await upsertSubscriptionFromStripe(sub, userId || null);
          if (!result.ok) console.error('webhook checkout upsert:', result.error);
          // Card free trial started: remember this email / phone so delete + re-sign-up
          // gets no second free trial (hashes only; best effort, never fails the webhook).
          if (sub.status === 'trialing' && userId) {
            const admin = getSupabaseAdmin();
            if (admin) {
              const { recordTrialForUserId } = await import('@/lib/trial-history');
              await recordTrialForUserId(admin, userId, String(sub.metadata?.signup_offer || 'card'));
            }
          }
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        if (sub.metadata?.purpose === 'client_recurring_subscription') {
          break;
        }
        if (isCrewSeatSubscription(sub)) {
          const result = await upsertCrewSeatFromStripe(sub);
          if (!result.ok) console.error('webhook crew seat sub:', result.error);
          break;
        }
        if (isReceptionistAddonSubscription(sub)) {
          const result = await upsertReceptionistAddonFromStripe(sub);
          if (!result.ok) console.error('webhook receptionist addon sub:', result.error);
          break;
        }
        const result = await upsertSubscriptionFromStripe(sub);
        if (!result.ok) console.error('webhook sub upsert:', result.error);
        break;
      }
      case 'invoice.paid':
      case 'invoice.payment_failed':
      case 'invoice.finalized': {
        const invoice = event.data.object as Stripe.Invoice;
        const subRef = (invoice as any).subscription;
        if (!subRef) break;
        const subId = typeof subRef === 'string' ? subRef : subRef.id;
        const sub = await stripe.subscriptions.retrieve(subId);
        if (sub.metadata?.purpose === 'client_recurring_subscription') {
          break;
        }
        if (isCrewSeatSubscription(sub)) {
          const result = await upsertCrewSeatFromStripe(sub);
          if (!result.ok) console.error('webhook crew seat invoice:', result.error);
          break;
        }
        if (isReceptionistAddonSubscription(sub)) {
          const result = await upsertReceptionistAddonFromStripe(sub);
          if (!result.ok) console.error('webhook receptionist addon invoice:', result.error);
          break;
        }
        const result = await upsertSubscriptionFromStripe(sub);
        if (!result.ok) console.error('webhook invoice upsert:', result.error);
        break;
      }
      case 'charge.dispute.created':
      case 'charge.dispute.closed': {
        // Record once per dispute id and alert the EstimateAce owner.
        await handleDisputeEvent(stripe, event, 'platform');
        break;
      }

      default:
        break;
    }
  } catch (e) {
    console.error('webhook handler:', e);
    return NextResponse.json({ error: 'Handler failed' }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
