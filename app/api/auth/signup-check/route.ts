import { NextRequest, NextResponse } from 'next/server';
import { clientIp, rateLimit, tooManyRequests } from '@/lib/rate-limit';
import {
  DISPOSABLE_EMAIL_MESSAGE,
  emailDomain,
  hashIp,
  isDisposableEmail,
  SIGNUP_IP_LIMIT,
  SIGNUP_IP_RATE_LIMIT_MESSAGE,
  signupIpLimitPerHour,
} from '@/lib/signup-guard';

/**
 * Pre-signup check called by /trial right before supabase.auth.signUp:
 *  - disposable / temporary email domain → 400 { code: 'disposable_email' }
 *  - more than SIGNUP_IP_LIMIT_PER_HOUR (default 5) signup attempts from this IP in an
 *    hour → 429 { code: 'ip_rate_limited' }. The IP is only stored as a salted hash in
 *    the rate-limit bucket name (public.rate_limit_counters, auto-cleaned after 3 days).
 *
 * This gives a friendly message on the form. The same rules are enforced server-side by
 * the Supabase "Before User Created" hook (/api/auth/hooks/before-user-created, needs
 * enabling in the Supabase dashboard) and, regardless of the hook, disposable emails
 * never get a free trial (lib/trial-history.ts).
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const email = String((body as { email?: unknown }).email || '').trim().toLowerCase().slice(0, 320);
  if (!emailDomain(email)) {
    return NextResponse.json({ error: 'Enter a valid email address.', code: 'invalid_email' }, { status: 400 });
  }
  if (isDisposableEmail(email)) {
    return NextResponse.json({ error: DISPOSABLE_EMAIL_MESSAGE, code: 'disposable_email' }, { status: 400 });
  }
  const limit = await rateLimit(
    `signup-check-ip:${hashIp(clientIp(request))}`,
    SIGNUP_IP_LIMIT.windowSec,
    signupIpLimitPerHour()
  );
  if (!limit.allowed) {
    const res = tooManyRequests(limit, SIGNUP_IP_RATE_LIMIT_MESSAGE);
    const json = await res.json();
    return NextResponse.json({ ...json, code: 'ip_rate_limited' }, { status: 429, headers: res.headers });
  }
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
