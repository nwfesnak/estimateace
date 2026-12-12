import { NextRequest, NextResponse } from 'next/server';
import { crewPermissionDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';
import { crewCanWriteDocumentRow } from '@/lib/crew-tab-access';
import { overlayStoredDocumentForCrewSend } from '@/lib/crew-access';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { sendEmailNotification, sendSmsNotification } from '@/lib/notifications';
import { guardUserSends } from '@/lib/send-guard';
import { friendlySmsFailure } from '@/lib/sms-send-error';
import { loadStoredSendSettings } from '@/lib/email-deposit-source';
import { claimSubscriptionMarker } from '@/lib/server-markers';
import { createClientActionToken } from '@/lib/client-action-token';
import { getAppUrl } from '@/lib/stripe-server';
import { isClientSelectedOption, isOptionalLine } from '@/lib/optional-line-items';
import { stripItemTranslations } from '@/lib/item-translations';
import {
  clipLineItemDescription,
  clipLineItemList,
  LINE_ITEM_DESCRIPTION_EMAIL_STYLE,
} from '@/lib/line-item-limits';
import { enforceAppAccess } from '@/lib/billing-access';
import {
  emailLinePhotoThumbsHtml,
  emailRenderingsBlockHtml,
  emailSitePhotosBlockHtml,
  sanitizeEmailLinePhotoUrls,
  sanitizeEmailSiteLinePhotos,
} from '@/lib/email-line-photos';
import { emailButtonLabel, emailButtonSublineText, emailSmsLinkLabel } from '@/lib/email-action-labels';
import {
  itemBreakdownForEmailHtml,
  itemBreakdownForEmailText,
  presentClientEstimate,
  renderEmailDiscountRowsHtml,
  renderEmailDiscountText,
} from '@/lib/client-estimate-display';
import { effectiveLineItemColumns, lineItemDetailText } from '@/lib/line-item-columns';
import {
  withInvoiceNotificationSent,
  type InvoiceNotificationChannel,
} from '@/lib/invoice-notification-state';
import { updateSettingsProfile } from '@/lib/invoice-notification-state-server';

type LineItem = {
  description?: string;
  qty?: number;
  unit?: string;
  price?: number;
  total?: number;
  materialsList?: unknown[];
  materialBreakdown?: unknown;
  laborBreakdown?: unknown;
  breakdownUserEdited?: boolean;
  breakdownLocked?: boolean;
  [key: string]: unknown;
};

function money(n: number) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function escapeHtml(s: string) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Send estimate/invoice summary to client emails (and optional SMS).
 * Includes materials/labor/cost breakdowns when those toggles are on for the document.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, error: authError } = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    }
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const body = await request.json().catch(() => ({}));
    // Restricted crew hold redacted prices in the browser: send the owner's real values.
    {
      const adminForCrew = getSupabaseAdmin();
      if (adminForCrew && body && typeof body === 'object') {
        await overlayStoredDocumentForCrewSend(adminForCrew, user.id, body);
      }
    }
    const emails: string[] = Array.isArray(body.emails)
      ? body.emails.map((e: any) => String(e || '').trim()).filter(Boolean)
      : [];
    const phones: string[] = Array.isArray(body.phones)
      ? body.phones.map((p: any) => String(p || '').trim()).filter(Boolean)
      : [];

    const documentType = body.documentType === 'invoice' ? 'invoice' : 'estimate';
    const docLabel = documentType === 'invoice' ? 'Invoice' : 'Estimate';
    const invoiceNumber = String(body.invoiceNumber || '').trim() || 'N/A';
    const jobName = String(body.jobName || '').trim() || 'Client';
    const company = String(body.company || '').trim() || 'Your contractor';
    const companyPhone = String(body.companyPhone || '').trim();
    const companyEmail = String(body.companyEmail || '').trim();
    const address = String(body.address || '').trim();
    const city = String(body.city || '').trim();
    const state = String(body.state || '').trim();
    const zipCode = String(body.zipCode || '').trim();
    const date = String(body.date || '').trim();
    const terms = String(body.terms || '').trim();
    const termsDisplayMode = body.termsDisplayMode === 'printed' ? 'printed' : 'link';
    const grandTotal = Number(body.grandTotal) || 0;
    const amountPaid = Number(body.amountPaid) || 0;
    const items: LineItem[] = stripItemTranslations(Array.isArray(body.items) ? body.items : []);
    const subtotalBeforeDiscount = Math.max(
      0,
      Number(body.subtotalBeforeDiscount) ||
        items.reduce(
          (s, it) => s + (Number(it.total) || Number(it.qty || 0) * Number(it.price || 0)),
          0
        )
    );
    const discountAmount = Math.max(0, Number(body.discountAmount) || 0);
    const discountDescription = String(body.discountDescription || '').trim() || 'Discount';
    const taxAmount = Math.max(0, Number(body.taxAmount) || 0);
    const presentation = presentClientEstimate({
      showClientEstimateDisplay: body.showClientEstimateDisplay !== false,
      showDiscountOnEstimate: body.showDiscountOnEstimate === true,
      discountAmount,
      breakdownSettings: body.breakdownSettings || {},
    });
    const showDiscount = presentation.showDiscountLine;
    if (emails.length === 0 && phones.length === 0) {
      return NextResponse.json(
        { error: 'Select at least one email or phone number.' },
        { status: 400 }
      );
    }

    // Workspace owner (crew → owner) for client action links
    const admin = getSupabaseAdmin();
    // Seat-aware: inactive crew never act in the owner's workspace.
    const ws = await requireWorkspaceOwner(user.id, admin, { requireFinancials: true, requireFullRole: true });
    if (ws.denied) return ws.denied;
    if (
      ws.isCrew &&
      !crewCanWriteDocumentRow(ws.tabAccess, { id: invoiceNumber, documentType }, { isNew: false })
    ) {
      return crewPermissionDeniedResponse();
    }
    const ownerUserId = ws.ownerUserId;

    // Deposit %, minimum and card-fee settings: use the SAVED estimate (the same source the client
    // approve page reads) so the email can never show a different deposit than the link. Only a
    // draft that is not saved yet falls back to the values sent by the editor.
    const stored = await loadStoredSendSettings(admin, ownerUserId, invoiceNumber);
    const depositPercent = stored
      ? stored.depositPercent
      : Math.max(0, Number(body.depositPercent) || 0);
    const showDepositOnApproval = stored
      ? stored.showDepositOnApproval
      : body.showDepositOnApproval !== false;
    const depositMinimumAmount = stored
      ? stored.depositMinimumAmount
      : Math.max(0, Number(body.depositMinimumAmount) || 0);
    // Fee language only when contractor charges CC fees; Zelle / mail never do
    const chargeCCFee = stored ? stored.chargeCCFee : body.chargeCCFee === true;
    const feePctSource = stored ? stored.ccFeePercentage : Number(body.ccFeePercentage);
    const ccFeePercentage =
      chargeCCFee && feePctSource > 0 ? feePctSource : chargeCCFee ? 2.9 : 0;
    const { resolveAmountDue, computeProcessingFee } = await import('@/lib/stripe-fees');
    const due = resolveAmountDue({
      documentType,
      grandTotal,
      amountPaid,
      depositPercent,
      showDepositOnApproval,
      depositMinimumAmount,
    });
    const depositDue = due.depositDue;
    const amountDueNow = due.amountDueNow;
    // Example card fee only when company charges fees (Zelle / mail check never have fees)
    const exampleFee = computeProcessingFee(amountDueNow, {
      method: 'stripe',
      chargeFees: chargeCCFee,
      percentRate: chargeCCFee ? ccFeePercentage : 0,
      fixedFee: chargeCCFee ? undefined : 0,
    });


    // Abuse guard: confirmed email, sane recipient count, per-account daily quotas.
    if (emails.length > 10 || phones.length > 5) {
      return NextResponse.json(
        { error: 'Too many recipients. Send to at most 10 emails and 5 phone numbers at a time.' },
        { status: 400 }
      );
    }
    {
      const denied = await guardUserSends(user, ownerUserId, {
        email: emails.length,
        sms: phones.length,
      });
      if (denied) return denied;
    }

    // Certificate of Insurance — show email button only if contractor has one uploaded
    let hasCertificate = !!String(body.certificateUrl || '').trim();
    if (!hasCertificate && admin) {
      try {
        const { data: settingsRow } = await admin
          .from('estimates')
          .select('profile')
          .eq('id', `SETTINGS-${ownerUserId}`)
          .maybeSingle();
        hasCertificate = !!String((settingsRow?.profile as any)?.certificateUrl || '').trim();
      } catch {
        /* optional */
      }
    }

    const appUrl = getAppUrl(request.url);
    const actionToken = createClientActionToken({
      uid: ownerUserId,
      inv: invoiceNumber,
      typ: documentType,
      expDays: 60,
    });
    const actionUrl = `${appUrl}/client/approve?token=${encodeURIComponent(actionToken)}`;
    const termsUrl = `${appUrl}/client/terms?token=${encodeURIComponent(actionToken)}`;
    const certificateUrl = `${appUrl}/client/certificate?token=${encodeURIComponent(actionToken)}`;

    // Estimate whose deposit is already (partly) paid: the email/text must match the client
    // link — "Deposit received" with what was paid, or "Remaining deposit" with the difference.
    const estimateDepositCovered = documentType === 'estimate' && due.depositCovered;
    const estimateDepositPartlyPaid = documentType === 'estimate' && due.depositPartlyPaid;

    const totalDueLabel = estimateDepositCovered
      ? 'Deposit received'
      : estimateDepositPartlyPaid
        ? 'Remaining deposit'
        : documentType === 'estimate' && depositDue >= 0.5
          ? 'Deposit due'
          : amountPaid > 0
            ? 'Balance due'
            : 'Total due';

    const totalDueAmount = estimateDepositCovered
      ? amountPaid
      : estimateDepositPartlyPaid
        ? amountDueNow
        : documentType === 'estimate' && depositDue >= 0.5
          ? depositDue
          : amountDueNow;

    const hasEmailPhotos =
      (Array.isArray(body.sitePhotoUrls) && body.sitePhotoUrls.length > 0) ||
      Object.keys(sanitizeEmailLinePhotoUrls(body.linePhotoUrls)).length > 0 ||
      (Array.isArray(body.jobRenderings) && body.jobRenderings.length > 0);
    // The main button says the client can LOOK first (estimate details + photos, or the invoice);
    // approving / paying happens on the page it opens, and the amount sits in the line under it.
    const docKind = documentType === 'invoice' ? 'invoice' : 'estimate';
    const payButtonLabelPlain = emailButtonLabel(docKind, hasEmailPhotos);
    const payButtonSubline = emailButtonSublineText({
      documentType: docKind,
      amountDueNow,
      totalDueLabel,
      totalDueAmount,
      moneyText: money(totalDueAmount),
    });
    const smsLinkLabel = emailSmsLinkLabel(docKind);
    const payButtonLabelHtml = escapeHtml(payButtonLabelPlain);

    const location = [address, city, state, zipCode].filter(Boolean).join(', ');
    const includedItems = items.filter(
      (it) => !isOptionalLine(it) || isClientSelectedOption(it)
    );
    const openOptionalItems = items.filter(
      (it) => isOptionalLine(it) && !isClientSelectedOption(it)
    );
    // Contractor's choice of line-item columns (display only; totals math never reads it).
    // Optional add-on lines always keep their price so the client can decide.
    const lineCols = effectiveLineItemColumns(body.lineItemColumns, 'email');
    const formatLine = (it: LineItem, i: number, keepTotal = false) => {
      const desc = clipLineItemDescription(it.description);
      const total = money(Number(it.total) || Number(it.qty || 0) * Number(it.price || 0));
      const detail = lineItemDetailText(it, lineCols, money);
      const tail = [detail, lineCols.total || keepTotal ? total : '']
        .filter(Boolean)
        .join(' — ');
      const head = tail ? `${i + 1}. ${desc} — ${tail}` : `${i + 1}. ${desc}`;
      const breakdown = itemBreakdownForEmailText(it, presentation);
      return breakdown ? `${head}\n${breakdown}` : head;
    };
    const lineLines = clipLineItemList(includedItems)
      .map((it, i) => formatLine(it, i))
      .join('\n');
    const optionalLines = clipLineItemList(openOptionalItems)
      .map((it, i) => formatLine(it, i, true))
      .join('\n');

    const subject = `${docLabel} ${invoiceNumber} from ${company}`;

    // Keep plain text short so nothing important is clipped
    const text = [
      `${company} sent you a ${docLabel.toLowerCase()}.`,
      `${docLabel} # ${invoiceNumber}${date ? ` · ${date}` : ''}`,
      `Client: ${jobName}`,
      location ? `Job: ${location}` : '',
      '',
      `${totalDueLabel}: ${money(totalDueAmount)}`,
      amountDueNow >= 0.5 && chargeCCFee && exampleFee.feeAmount > 0
        ? `Stripe credit card fee: ${money(exampleFee.feeAmount)}\nPay by Stripe credit card: ${money(exampleFee.totalAmount)}\nVenmo, PayPal, Zelle, and mail check stay ${money(totalDueAmount)} with no processing fee.`
        : '',
      '',
      `${payButtonLabelPlain}: ${actionUrl}`,
      payButtonSubline,
      terms && termsDisplayMode === 'link' ? `Terms & Conditions: ${termsUrl}` : '',
      terms && termsDisplayMode === 'printed'
        ? `Terms & Conditions (printed on document):\n${terms.slice(0, 2500)}${terms.length > 2500 ? '\n…' : ''}`
        : '',
      hasCertificate ? `Certificate of Insurance: ${certificateUrl}` : '',
      '',
      renderEmailDiscountText({
        showDiscountLine: showDiscount,
        subtotalBeforeDiscount,
        discountAmount,
        discountDescription,
      }),
      `Grand total: ${money(grandTotal)}`,
      amountPaid > 0 ? `Already paid: ${money(amountPaid)}` : '',
      lineLines ? `\nItems:\n${lineLines}` : '',
      optionalLines
        ? `\nOptional — client can add these on the estimate link:\n${optionalLines}`
        : '',
      '',
      companyPhone ? `Phone: ${companyPhone}` : '',
      companyEmail ? `Email: ${companyEmail}` : '',
      '— EstimateAce',
    ]
      .filter((line) => line !== '')
      .join('\n');

    // Compact line list (no long breakdowns in email — keeps Total due + buttons above Gmail clip)
    // Line photos: always under their own line; also in the Site photos block when the switch is on.
    const linePhotoUrls = sanitizeEmailLinePhotoUrls(body.linePhotoUrls);
    const siteLinePhotos = sanitizeEmailSiteLinePhotos(body.siteLinePhotos, body.includeSitePhotos !== false);
    const rowHtmlFor = (list: LineItem[], keepTotal = false) =>
      clipLineItemList(list)
        .map((it) => {
          const desc = escapeHtml(clipLineItemDescription(it.description));
          const total = money(Number(it.total) || Number(it.qty || 0) * Number(it.price || 0));
          const breakdownHtml = itemBreakdownForEmailHtml(it, presentation);
          const detail = lineItemDetailText(it, lineCols, money);
          const detailHtml = detail
            ? `<div style="font-size:12px;color:#64748b;margin-top:2px;">${escapeHtml(detail)}</div>`
            : '';
          const totalCell =
            lineCols.total || keepTotal
              ? `
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:13px;white-space:nowrap;">${total}</td>`
              : '';
          return `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:13px;${LINE_ITEM_DESCRIPTION_EMAIL_STYLE}">${desc}${detailHtml}${
            it.id != null ? emailLinePhotoThumbsHtml(linePhotoUrls[String(it.id)], escapeHtml, actionUrl) : ''
          }${breakdownHtml}</td>${totalCell}
        </tr>`;
        })
        .join('');
    const rowsHtml = rowHtmlFor(includedItems);
    const optionalRowsHtml = rowHtmlFor(openOptionalItems, true);

    // Optional media (kept short — below main CTA so primary actions stay visible)
    const sitePhotoUrls: string[] = Array.isArray(body.sitePhotoUrls)
      ? body.sitePhotoUrls
          .map((u: any) => String(u || '').trim())
          .filter((u: string) => /^https?:\/\//i.test(u))
          .slice(0, 8)
      : [];
    const clientVideoUrls: string[] = Array.isArray(body.videoUrls)
      ? body.videoUrls
          .map((u: any) => String(u || '').trim())
          .filter((u: string) => /^https?:\/\//i.test(u))
          .slice(0, 6)
      : [];
    const jobRenderings: Array<{
      lineDescription: string;
      notes: string;
      beforeUrl: string;
      afterUrl: string;
    }> = Array.isArray(body.jobRenderings)
      ? body.jobRenderings
          .slice(0, 6)
          .map((r: any) => ({
            lineDescription: clipLineItemDescription(r?.lineDescription, ''),
            notes: String(r?.notes || '').slice(0, 120),
            beforeUrl: String(r?.beforeUrl || '').trim(),
            afterUrl: String(r?.afterUrl || '').trim(),
          }))
          .filter((r: any) => r.beforeUrl || r.afterUrl)
      : [];

    let mediaHtml = '';
    mediaHtml += emailSitePhotosBlockHtml(sitePhotoUrls, siteLinePhotos, escapeHtml, actionUrl);
    mediaHtml += emailRenderingsBlockHtml(jobRenderings, escapeHtml, actionUrl);
    if (clientVideoUrls.length > 0) {
      mediaHtml += `<div style="margin-top:16px;"><p style="font-size:13px;font-weight:600;margin:0 0 6px;">Videos</p><p style="font-size:12px;color:#475569;margin:0;">${clientVideoUrls.length} video(s) available when you open the payment page.</p></div>`;
    }

    /*
     * Simple email layout:
     * 1) Header  2) Total due  3) Pay button  4) Terms button
     * All near the top so Gmail "…" clip is less likely to hide actions.
     * No raw URL hyperlinks in HTML.
     */
    const actionButtonsHtml = `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px;">
    <tr>
      <td style="background:#ecfdf5;border:2px solid #10b981;border-radius:16px;padding:20px 16px;text-align:center;">
        <p style="margin:0 0 4px;font-size:13px;color:#065f46;font-weight:600;text-transform:uppercase;letter-spacing:0.03em;">
          ${escapeHtml(totalDueLabel)}
        </p>
        <p style="margin:0 0 16px;font-size:32px;font-weight:800;color:#064e3b;line-height:1.1;">
          ${money(totalDueAmount)}
        </p>
        <!--[if mso]>
        <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${escapeHtml(actionUrl)}" style="height:48px;v-text-anchor:middle;width:260px;" arcsize="12%" fillcolor="#10b981" stroke="f">
          <w:anchorlock/>
          <center style="color:#ffffff;font-family:sans-serif;font-size:16px;font-weight:bold;">${payButtonLabelHtml}</center>
        </v:roundrect>
        <![endif]-->
        <!--[if !mso]><!-- -->
        <a href="${escapeHtml(actionUrl)}"
           style="display:inline-block;background:#10b981;color:#ffffff !important;text-decoration:none;font-weight:700;font-size:16px;padding:14px 28px;border-radius:12px;mso-hide:all;">
          ${payButtonLabelHtml}
        </a>
        <!--<![endif]-->
        ${payButtonSubline ? `<p style="margin:10px 0 0;font-size:13px;color:#065f46;line-height:1.4;">${escapeHtml(payButtonSubline)}</p>` : ''}
        ${
          terms && termsDisplayMode === 'link'
            ? `<p style="margin:14px 0 0;font-size:13px;"><a href="${escapeHtml(termsUrl)}" style="color:#0f766e;">Read terms</a></p>`
            : ''
        }
        ${
          terms && termsDisplayMode === 'printed'
            ? `
        <div style="margin:20px 0 8px;padding:14px;border:1px solid #cbd5e1;border-radius:12px;background:#f8fafc;text-align:left;">
          <p style="margin:0 0 8px;font-size:14px;font-weight:700;color:#0f172a;">Terms &amp; Conditions</p>
          <p style="margin:0;font-size:12px;color:#334155;white-space:pre-wrap;line-height:1.45;">${escapeHtml(terms.slice(0, 3500))}${terms.length > 3500 ? '…' : ''}</p>
        </div>
        `
            : ''
        }
        ${
          hasCertificate
            ? `<p style="margin:8px 0 0;font-size:13px;"><a href="${escapeHtml(certificateUrl)}" style="color:#1e40af;">Insurance certificate</a></p>`
            : ''
        }
      </td>
    </tr>
  </table>`;

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${escapeHtml(docLabel)} ${escapeHtml(invoiceNumber)}</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;line-height:1.45;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
    ${escapeHtml(totalDueLabel)} ${money(totalDueAmount)} — ${escapeHtml(company)}
  </div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f8fafc;">
    <tr>
      <td style="padding:16px 12px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
          <tr>
            <td style="padding:20px 20px 8px;">
              <p style="margin:0;font-size:13px;color:#64748b;">${escapeHtml(company)}</p>
              <h1 style="font-size:20px;margin:4px 0 0;font-weight:700;color:#0f172a;">
                ${escapeHtml(docLabel)} ${escapeHtml(invoiceNumber)}
              </h1>
              <p style="margin:6px 0 0;font-size:13px;color:#64748b;">
                ${escapeHtml(jobName)}${date ? ` · ${escapeHtml(date)}` : ''}
              </p>
              ${location ? `<p style="margin:4px 0 0;font-size:12px;color:#94a3b8;">${escapeHtml(location)}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:8px 16px 4px;">
              ${actionButtonsHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:4px 20px 16px;">
              <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.04em;">Summary</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                ${renderEmailDiscountRowsHtml({
                  showDiscountLine: showDiscount,
                  subtotalBeforeDiscount,
                  discountAmount,
                  discountDescription,
                })}
                ${taxAmount > 0 ? `<tr><td style="padding:4px 0;font-size:13px;color:#64748b;">Tax</td><td style="padding:4px 0;font-size:13px;text-align:right;">${money(taxAmount)}</td></tr>` : ''}
                <tr><td style="padding:6px 0;font-size:15px;font-weight:700;">Grand total</td><td style="padding:6px 0;font-size:15px;font-weight:700;text-align:right;">${money(grandTotal)}</td></tr>
                ${amountPaid > 0 ? `<tr><td style="padding:4px 0;font-size:13px;color:#64748b;">Already paid</td><td style="padding:4px 0;font-size:13px;text-align:right;">${money(amountPaid)}</td></tr>` : ''}
                <tr><td style="padding:8px 0 0;font-size:16px;font-weight:800;color:#065f46;">${escapeHtml(totalDueLabel)}</td><td style="padding:8px 0 0;font-size:16px;font-weight:800;color:#065f46;text-align:right;">${money(totalDueAmount)}</td></tr>
                ${
                  amountDueNow >= 0.5 && chargeCCFee && exampleFee.feeAmount > 0
                    ? `<tr><td colspan="2" style="padding:8px 0 0;font-size:12px;color:#64748b;">Paying by card adds ${money(exampleFee.feeAmount)}. Venmo, PayPal, Zelle, and a check stay ${money(totalDueAmount)}.</td></tr>`
                    : ''
                }
              </table>
            </td>
          </tr>
          ${
            rowsHtml
              ? `<tr>
            <td style="padding:0 20px 16px;">
              <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.04em;">Line items</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;">
                <tr style="background:#f8fafc;">
                  <th style="text-align:left;padding:8px;font-size:12px;color:#64748b;">Description</th>
                  <th style="text-align:right;padding:8px;font-size:12px;color:#64748b;">Total</th>
                </tr>
                ${rowsHtml}
              </table>
            </td>
          </tr>`
              : ''
          }
          ${
            optionalRowsHtml
              ? `<tr>
            <td style="padding:0 20px 16px;">
              <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#b45309;text-transform:uppercase;letter-spacing:0.04em;">Optional — add on the estimate</p>
              <p style="margin:0 0 8px;font-size:12px;color:#92400e;">These are not in the total yet. Open the estimate link to choose which ones to add.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #fcd34d;border-radius:8px;">
                <tr style="background:#fffbeb;">
                  <th style="text-align:left;padding:8px;font-size:12px;color:#92400e;">Option</th>
                  <th style="text-align:right;padding:8px;font-size:12px;color:#92400e;">Add</th>
                </tr>
                ${optionalRowsHtml}
              </table>
            </td>
          </tr>`
              : ''
          }
          ${
            mediaHtml
              ? `<tr><td style="padding:0 20px 16px;">${mediaHtml}</td></tr>`
              : ''
          }
          <tr>
            <td style="padding:12px 20px 20px;border-top:1px solid #f1f5f9;">
              <p style="margin:0;font-size:13px;color:#475569;">
                Questions?
                ${companyPhone ? ` Call ${escapeHtml(companyPhone)}` : ''}${
                  companyPhone && companyEmail ? ' · ' : ''
                }${companyEmail ? `Email ${escapeHtml(companyEmail)}` : ''}
              </p>
              <p style="margin:10px 0 0;font-size:11px;color:#94a3b8;">Sent via EstimateAce</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const replyTo =
      companyEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(companyEmail)
        ? companyEmail
        : undefined;

    const emailsSent: string[] = [];
    const smsSent: string[] = [];
    const errors: string[] = [];

    for (const email of emails) {
      const result = await sendEmailNotification(email, subject, text, {
        html,
        replyTo,
        // Client inbox shows contractor company, e.g. Mitigation Hero <mitigationhero@estimateace.com>
        companyName: company,
      });
      if (result.ok) emailsSent.push(email);
      else errors.push(`${email}: ${result.error}`);
    }

    const smsBody = `${company}: ${docLabel} ${invoiceNumber} for ${jobName}. ${totalDueLabel} ${money(totalDueAmount)}. ${smsLinkLabel}: ${actionUrl}${companyPhone ? ` Call ${companyPhone}.` : ''}`;
    // Twilio answers 201 "queued" for texts that the carrier or Twilio then fails a moment later
    // (recipient replied STOP -> 21610, unregistered sender -> 30034, ...). Without waiting for the
    // delivery status those were reported as "SMS sent" and nothing arrived. Wait briefly, in
    // parallel so several numbers do not add up, and report what really happened per number.
    const smsFailures: { phone: string; error: string; optedOut?: boolean; code?: number }[] = [];
    const smsResults = await Promise.all(
      phones.map(async (phone) => ({
        phone,
        result: await sendSmsNotification(phone, smsBody, { waitForStatus: true }),
      }))
    );
    for (const { phone, result } of smsResults) {
      if (result.ok) {
        smsSent.push(phone);
        continue;
      }
      const error = friendlySmsFailure(result);
      errors.push(`Text to ${phone} not sent: ${error}`);
      smsFailures.push({
        phone,
        error,
        ...(result.optedOut ? { optedOut: true } : {}),
        ...(result.errorCode ? { code: result.errorCode } : {}),
      });
    }

    const anyOk = emailsSent.length > 0 || smsSent.length > 0;
    if (!anyOk) {
      return NextResponse.json(
        {
          error:
            errors[0] ||
            'Nothing was sent. Check RESEND_API_KEY (email) and Twilio (SMS) on Vercel, then redeploy.',
          errors,
          emailsSent,
          smsSent,
          smsFailures,
        },
        { status: 502 }
      );
    }

    // Remember (server-side, once) that this workspace has sent a document. The lifecycle
    // emails use it to stop nudging "send your first estimate". Best-effort: never affects
    // the send result, and a missing column only logs a warning.
    try {
      await claimSubscriptionMarker(admin, ownerUserId, 'first_document_sent_at');
    } catch (markerErr) {
      console.warn('documents/send first-send marker:', markerErr);
    }

    // Dashboard "Last notification" (time + channel) for invoices. Manual sends are logged even
    // when the invoice's automatic reminders are paused. Best-effort: never affects the send.
    if (documentType === 'invoice' && admin && invoiceNumber && invoiceNumber !== 'N/A') {
      try {
        const channels: InvoiceNotificationChannel[] = [];
        if (emailsSent.length > 0) channels.push('email');
        if (smsSent.length > 0) channels.push('sms');
        const at = new Date().toISOString();
        await updateSettingsProfile(admin, ownerUserId, (p) =>
          withInvoiceNotificationSent(p, invoiceNumber, { at, channels, kind: 'manual' })
        );
      } catch (logErr) {
        console.warn('documents/send invoice notification log:', logErr);
      }
    }

    return NextResponse.json({
      ok: true,
      emailsSent,
      smsSent,
      smsFailures,
      errors,
      partial: errors.length > 0,
      actionUrl,
    });
  } catch (e: unknown) {
    console.error('documents/send:', e);
    return NextResponse.json({ error: 'Send failed' }, { status: 500 });
  }
}
