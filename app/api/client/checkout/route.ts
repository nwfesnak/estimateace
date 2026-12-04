import { NextRequest, NextResponse } from 'next/server';
import { verifyClientActionToken } from '@/lib/client-action-token';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { CARD_PAYMENTS_NOT_SET_UP_CODE, createJobCheckoutSession } from '@/lib/job-payments';
import { getAppUrl } from '@/lib/stripe-server';

/**
 * Public (token-gated) Stripe Checkout for deposit / balance.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = String(body.token || '').trim();
    const kind = String(body.kind || 'deposit').toLowerCase() === 'balance' ? 'balance' : 'deposit';
    const requestedMethod = String(body.method || 'card').toLowerCase();
    const wantBank =
      requestedMethod === 'bank' ||
      requestedMethod === 'ach' ||
      requestedMethod === 'us_bank_account';
    const clientEmail = String(body.clientEmail || '').trim();

    const verified = verifyClientActionToken(token);
    if (!verified.ok) {
      return NextResponse.json({ error: verified.error }, { status: 400 });
    }

    const { uid, inv, typ } = verified.payload;
    const admin = getSupabaseAdmin();

    let row: any = null;
    if (admin) {
      const byId = await admin.from('estimates').select('*').eq('id', inv).eq('user_id', uid).maybeSingle();
      row = byId.data;
      if (!row) {
        const byNum = await admin
          .from('estimates')
          .select('*')
          .eq('user_id', uid)
          .eq('invoiceNumber', inv)
          .limit(1)
          .maybeSingle();
        row = byNum.data;
      }
    }

    if (!row) {
      return NextResponse.json({ error: 'Document not found for this payment link.' }, { status: 404 });
    }

    let profile = (row?.profile || {}) as any;
    const ownerEmails: string[] = [];
    try {
      const { data: settingsRow } = admin
        ? await admin
            .from('estimates')
            .select('profile')
            .eq('id', `SETTINGS-${uid}`)
            .maybeSingle()
        : { data: null };
      const sp = (settingsRow?.profile || {}) as any;
      if (sp && typeof sp === 'object') {
        if (sp.email) ownerEmails.push(String(sp.email));
        const { resolveJobSettingsFromDoc } = await import('@/lib/job-settings-snapshot');
        const snap = resolveJobSettingsFromDoc(profile, sp);
        profile = {
          ...profile,
          chargeCCFee: snap.chargeCCFee,
          ccFeePercentage: snap.ccFeePercentage,
          depositPercentage: snap.depositPercentage,
          showDepositOnApproval: snap.showDepositOnApproval,
          depositMinimumAmount: snap.depositMinimumAmount,
        };
      }
      if (admin) {
        const { data: authUser } = await admin.auth.admin.getUserById(uid);
        if (authUser?.user?.email) ownerEmails.push(String(authUser.user.email));
      }
    } catch {
      /* pay the document amount even if settings cannot be read */
    }
    const ownerEmailSet = new Set(
      ownerEmails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'))
    );
    const jobClientEmail = (Array.isArray(row.emails) ? row.emails : [])
      .map((e: unknown) => String(e || '').trim())
      .find((e: string) => e.includes('@') && !ownerEmailSet.has(e.toLowerCase()));
    const requestedPayer = String(clientEmail || '').trim();
    const payerEmail =
      requestedPayer && !ownerEmailSet.has(requestedPayer.toLowerCase())
        ? requestedPayer
        : jobClientEmail || '';
    // Same total as approve page /api/client/document (discount applied; labor not double-counted)
    const { computeDocumentGrandTotal } = await import('@/lib/document-totals');
    const grandTotal = computeDocumentGrandTotal(row);
    const amountPaid = Number(row?.amountPaid ?? row?.amount_paid) || 0;
    const depositPercent = Number(profile.depositPercentage) || 0;
    const documentType = String(row?.documentType || row?.document_type || typ || 'estimate');

    const { resolveAmountDue } = await import('@/lib/stripe-fees');
    const due = resolveAmountDue({
      documentType,
      grandTotal,
      amountPaid,
      depositPercent,
      showDepositOnApproval: profile.showDepositOnApproval !== false,
      depositMinimumAmount: Math.max(0, Number(profile.depositMinimumAmount) || 0),
    });

    // Force correct amount: estimate → deposit still owed (deposit − already paid);
    // invoice → remaining balance. Never trust the amount the browser posts.
    const amount = due.amountDueNow;

    // The estimate's deposit is already covered: refuse before any Stripe session exists,
    // so reopening the link and paying again cannot charge the deposit twice.
    if (due.documentType === 'estimate' && due.depositCovered) {
      return NextResponse.json(
        {
          error: 'Deposit already paid',
          code: 'deposit_already_paid',
          amountPaid: due.amountPaid,
          depositDue: due.depositDue,
          depositRemaining: due.depositRemaining,
        },
        { status: 409 }
      );
    }

    if (!Number.isFinite(amount) || amount < 0.5) {
      return NextResponse.json(
        {
          error:
            due.payKind === 'deposit'
              ? 'Deposit amount is too small or not set. Contact your contractor.'
              : 'Balance due is too small or already paid.',
        },
        { status: 400 }
      );
    }

    const invoiceNumber = String(row?.invoiceNumber || row?.invoicenumber || inv);
    const invoiceId = String(row?.id || inv);
    const jobName = String(row?.jobName || row?.jobname || body.jobName || '');

    // Pass processing fee to client only when contractor opted in (Profile → Client payments).
    // Zelle / mail check are outside Stripe and never include a fee.
    const chargeFees =
      profile.chargeCCFee === true ||
      profile.chargeCCFee === 'true' ||
      profile.chargeCCFee === 1 ||
      profile.chargeCCFee === '1';
    const feePercentRate = chargeFees
      ? Number(profile.ccFeePercentage) > 0
        ? Number(profile.ccFeePercentage)
        : 2.9
      : 0;

    const appUrl = getAppUrl(request.url);
    const returnBase = `${appUrl}/client/approve?token=${encodeURIComponent(token)}`;

    const result = await createJobCheckoutSession({
      ownerUserId: uid,
      amount,
      invoiceId,
      invoiceNumber,
      documentType: due.documentType,
      jobName,
      clientEmail: payerEmail || undefined,
      requestUrl: request.url,
      paymentKind: due.payKind,
      // Stripe fills in {CHECKOUT_SESSION_ID}; the return page uses it to record the payment
      // right away (/api/client/checkout/confirm) instead of waiting only on the webhook.
      successUrl: `${returnBase}&paid=1&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${returnBase}&paid=0`,
      passProcessingFee: wantBank ? false : chargeFees,
      feePercentRate: wantBank ? 0 : feePercentRate,
      checkoutMethod: wantBank ? 'bank' : chargeFees ? 'card' : 'auto',
    });

    if (!result.ok || !result.url) {
      if (result.code === CARD_PAYMENTS_NOT_SET_UP_CODE) {
        // Contractor has not finished Stripe Connect. Never charge on the platform account;
        // the pay page keeps showing Venmo / PayPal / Zelle / mail check.
        return NextResponse.json(
          {
            error:
              'Card payments are not available for this contractor yet. Please choose another way to pay below, or contact your contractor.',
            code: result.code,
          },
          { status: 409 }
        );
      }
      return NextResponse.json(
        {
          error:
            result.error ||
            'Could not start card payment. The contractor may still need to finish Stripe setup.',
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      url: result.url,
      amount,
      kind,
      mode: result.mode,
    });
  } catch (e: unknown) {
    console.error('client/checkout:', e);
    return NextResponse.json({ error: 'Checkout failed' }, { status: 500 });
  }
}
