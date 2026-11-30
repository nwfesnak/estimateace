import { NextRequest, NextResponse } from 'next/server';
import { refuseInAppPurchase } from '@/lib/native-app-server';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getAppUrl, getStripe } from '@/lib/stripe-server';
import { enforceAppAccess } from '@/lib/billing-access';
import { ensureStripeCustomerForOwner } from '@/lib/crew-billing';
import { loadReceptionistBilling, receptionistAddonHasAccess } from '@/lib/receptionist-billing';
import { AI_PACKS, isAiPackKey, packPriceId } from '@/lib/ai-allowance';
import { aiPackCheckoutMetadata } from '@/lib/ai-packs';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/ai-pack  { packKey }
 * One-time Stripe Checkout (mode "payment") for an EA credit pack (+500 / +1,500) or the
 * +50 receptionist minutes pack. No subscription is created or changed, so free trials
 * keep running. A pack whose Stripe price id isn't configured yet answers 503
 * "coming soon" (the credit packs until Nathan approves the Stripe products).
 * Web only: the store apps never start a purchase (Apple 3.1.1, Google Play).
 */
export async function POST(request: NextRequest) {
  const nativeBlocked = refuseInAppPurchase(request);
  if (nativeBlocked) return nativeBlocked;
  try {
    const { user, error: authError } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const body = await request.json().catch(() => ({}));
    const packKey = String((body as { packKey?: unknown })?.packKey || '');
    if (!isAiPackKey(packKey)) return NextResponse.json({ error: 'Unknown pack.' }, { status: 400 });
    const pack = AI_PACKS[packKey];
    const priceId = packPriceId(packKey);
    if (!priceId) {
      return NextResponse.json(
        { error: 'Adding credits is coming soon.', code: 'pack_not_available' },
        { status: 503 }
      );
    }

    const stripe = getStripe();
    const admin = getSupabaseAdmin();
    if (!stripe || !admin) {
      return NextResponse.json({ error: 'Payments are not available right now. Please try again later.' }, { status: 503 });
    }

    // Crew draw from the owner's wallet; only the owner buys.
    const { data: selfCrew } = await admin.from('crew_members').select('id').eq('crew_user_id', user.id).maybeSingle();
    if (selfCrew) {
      return NextResponse.json({ error: 'You share your account owner\'s AI credits. Ask them to add more.' }, { status: 403 });
    }

    if (pack.requiresReceptionistAddon && !receptionistAddonHasAccess(await loadReceptionistBilling(user.id))) {
      return NextResponse.json(
        { error: 'Receptionist minute packs need an active AI Phone Receptionist add-on.' },
        { status: 400 }
      );
    }

    const customerId = await ensureStripeCustomerForOwner(user.id, user.email);
    if (!customerId) return NextResponse.json({ error: 'Could not start checkout.' }, { status: 500 });

    const appUrl = getAppUrl(request.url);
    const metadata = aiPackCheckoutMetadata(user.id, packKey);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer: customerId,
      client_reference_id: user.id,
      line_items: [{ price: priceId, quantity: 1 }],
      payment_method_types: ['card'],
      allow_promotion_codes: false,
      success_url: `${appUrl}/?billing=ai_pack_success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/?billing=ai_pack_cancel`,
      metadata,
      payment_intent_data: {
        metadata,
        description: pack.name,
      },
    });
    if (!session.url) return NextResponse.json({ error: 'Could not start checkout.' }, { status: 500 });
    return NextResponse.json({ ok: true, url: session.url, packKey, priceDisplay: pack.priceDisplay });
  } catch (e) {
    console.error('billing/ai-pack:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Could not start checkout. Please try again.' }, { status: 500 });
  }
}
