import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { verifyClientActionToken } from '@/lib/client-action-token';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getPaymentAccount, markDocumentPaidFromJobCheckout } from '@/lib/job-payments';
import { getStripe } from '@/lib/stripe-server';

export const runtime = 'nodejs';

/**
 * Client returns from Stripe Checkout (success_url has session_id={CHECKOUT_SESSION_ID}).
 * Look the session up on the contractor's own connected account and record the payment, so the
 * contractor's amount due updates (and they get the "deposit received" email) even when the
 * Connect webhook is late or not delivered. Same idempotent writer as the webhook, so a payment
 * reported by both is counted once.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = String(body.token || '').trim();
    const sessionId = String(body.sessionId || '').trim();
    if (!/^cs_(test_|live_)?[A-Za-z0-9]+$/.test(sessionId) || sessionId.length > 255) {
      return NextResponse.json({ error: 'Invalid payment session.' }, { status: 400 });
    }
    const verified = verifyClientActionToken(token);
    if (!verified.ok) {
      return NextResponse.json({ error: verified.error }, { status: 400 });
    }
    const { uid, inv } = verified.payload;

    const admin = getSupabaseAdmin();
    const stripe = getStripe();
    if (!admin || !stripe) {
      return NextResponse.json({ error: 'Payments are not configured.' }, { status: 503 });
    }

    let row: { id?: string } | null = null;
    const byId = await admin.from('estimates').select('id').eq('id', inv).eq('user_id', uid).maybeSingle();
    row = byId.data as { id?: string } | null;
    if (!row) {
      const byNum = await admin
        .from('estimates')
        .select('id')
        .eq('user_id', uid)
        .eq('invoiceNumber', inv)
        .limit(1)
        .maybeSingle();
      row = byNum.data as { id?: string } | null;
    }
    if (!row?.id) {
      return NextResponse.json({ error: 'Document not found for this payment link.' }, { status: 404 });
    }

    // Only the contractor's own connected account (never a session id from elsewhere).
    const account = await getPaymentAccount(uid);
    const stripeAccount = String(account?.stripe_account_id || '').trim();
    if (!/^acct_[A-Za-z0-9]+$/.test(stripeAccount)) {
      return NextResponse.json({ error: 'Card payments are not set up for this contractor.' }, { status: 409 });
    }

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId, undefined, { stripeAccount });
    } catch {
      return NextResponse.json({ error: 'Payment session not found.' }, { status: 404 });
    }

    const md = session.metadata || {};
    if (md.purpose !== 'job_payment' || md.supabase_user_id !== uid || md.invoice_id !== row.id) {
      return NextResponse.json({ error: 'This payment does not belong to this document.' }, { status: 403 });
    }
    if (session.payment_status !== 'paid') {
      // ACH / delayed methods: the webhook records it when the bank payment clears.
      return NextResponse.json({ ok: true, recorded: false, pending: true, paymentStatus: session.payment_status });
    }

    const r = await markDocumentPaidFromJobCheckout(session, { stripeAccount, source: 'return' });
    if (!r.ok) {
      console.error('client/checkout/confirm:', r.error);
      return NextResponse.json({ error: 'Payment received; your contractor will see it shortly.' }, { status: 502 });
    }
    return NextResponse.json({
      ok: true,
      recorded: !r.duplicate,
      duplicate: !!r.duplicate,
      amountPaid: r.amountPaid,
    });
  } catch (e: unknown) {
    console.error('client/checkout/confirm:', e);
    return NextResponse.json({ error: 'Could not confirm payment.' }, { status: 500 });
  }
}
