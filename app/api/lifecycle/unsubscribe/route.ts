import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { verifyLifecycleUnsubscribeToken } from '@/lib/lifecycle-unsubscribe-token';
import { recordLifecycleOptOut } from '@/lib/lifecycle-optout';
import { COMPANY_NAME, COMPANY_POSTAL_ADDRESS } from '@/lib/company-address';

export const dynamic = 'force-dynamic';

/**
 * Unsubscribe from the EstimateAce onboarding tips (day-1 nudge, day-3 tip).
 *  - GET shows a confirm button. It does NOT opt anyone out by itself, so mail scanners and
 *    link previews that open every link cannot unsubscribe people by accident.
 *  - POST records the opt-out. Mail apps use it for one-click unsubscribe (RFC 8058,
 *    List-Unsubscribe-Post), and the confirm button posts here too.
 * The token is a signed account id (see lib/lifecycle-unsubscribe-token.ts).
 */
function page(title: string, body: string, status = 200, form?: { token: string }) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head>
<body style="margin:0;background:#f8fafc;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a">
<div style="max-width:480px;margin:48px auto;padding:0 16px">
<div style="background:#059669;color:#fff;padding:16px 22px;border-radius:12px 12px 0 0;font-size:20px;font-weight:800">EstimateAce</div>
<div style="background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 12px 12px;padding:22px">
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
<p style="margin:0 0 16px;line-height:1.5">${esc(body)}</p>
${
  form
    ? `<form method="post" action="/api/lifecycle/unsubscribe?t=${encodeURIComponent(form.token)}"><button type="submit" style="background:#059669;color:#fff;border:0;padding:12px 18px;border-radius:10px;font-weight:700;font-size:16px;cursor:pointer">Yes, unsubscribe me</button></form>`
    : ''
}
<p style="margin:20px 0 0;font-size:12px;color:#94a3b8;line-height:1.5">${esc(COMPANY_NAME)}<br>${esc(COMPANY_POSTAL_ADDRESS)}</p>
</div></div></body></html>`;
  return new NextResponse(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function GET(request: NextRequest) {
  const token = String(request.nextUrl.searchParams.get('t') || '');
  if (!verifyLifecycleUnsubscribeToken(token).ok) {
    return page('This link is not valid', 'The unsubscribe link is invalid or incomplete. Reply to any EstimateAce email and we will take care of it.', 400);
  }
  return page(
    'Unsubscribe from EstimateAce tips?',
    'You will stop getting our onboarding tips. Emails about your estimates, invoices and account still come through.',
    200,
    { token }
  );
}

export async function POST(request: NextRequest) {
  const token = String(request.nextUrl.searchParams.get('t') || '');
  const verified = verifyLifecycleUnsubscribeToken(token);
  if (!verified.ok) {
    return page('This link is not valid', 'The unsubscribe link is invalid or incomplete. Reply to any EstimateAce email and we will take care of it.', 400);
  }
  const result = await recordLifecycleOptOut(getSupabaseAdmin(), verified.userId);
  if (result === 'unavailable') {
    return page('Something went wrong', 'We could not save your choice just now. Please try again in a minute, or reply to any EstimateAce email.', 503);
  }
  return page('You are unsubscribed', 'You will not get any more onboarding tips from EstimateAce.');
}
