import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import {
  DISPOSABLE_EMAIL_MESSAGE,
  hashIp,
  isDisposableEmail,
  SIGNUP_IP_LIMIT,
  SIGNUP_IP_RATE_LIMIT_MESSAGE,
  signupIpLimitPerHour,
} from '@/lib/signup-guard';
import { verifyStandardWebhook } from '@/lib/standard-webhook';

/**
 * Supabase Auth "Before User Created" HTTP hook: the server-side gate for public signups
 * (the /trial form calls Supabase directly, so app routes can't stop a scripted signup).
 *  - disposable / temporary email domains are rejected;
 *  - more than SIGNUP_IP_LIMIT_PER_HOUR (default 5) new accounts per IP per hour are
 *    rejected (IP kept only as a salted hash in the rate-limit bucket name).
 * Crew logins created by the app itself (app_metadata.is_crew) are always allowed.
 *
 * NOT ACTIVE until Nathan approves and:
 *  1. Supabase dashboard → Authentication → Hooks → "Before User Created" → HTTPS,
 *     URL https://app.estimateace.com/api/auth/hooks/before-user-created → generate secret;
 *  2. Vercel env SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET = that secret ("v1,whsec_..."),
 *     redeploy, THEN enable the hook.
 * Without the secret this route rejects the call (503) and does nothing (fail closed).
 * Response contract: {} (allow) or { error: { http_code, message } } (reject).
 */
export async function POST(request: NextRequest) {
  const secret = (process.env.SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET || '').trim();
  if (!secret) {
    console.error('before-user-created hook called but SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET is not set; rejecting.');
    return NextResponse.json({ error: { http_code: 503, message: 'Hook not configured' } }, { status: 503 });
  }
  const raw = await request.text();
  const verified = verifyStandardWebhook(secret, request.headers, raw);
  if (!verified.ok) {
    return NextResponse.json({ error: { http_code: 401, message: 'Invalid hook signature' } }, { status: 401 });
  }

  let payload: {
    metadata?: { ip_address?: string };
    user?: { email?: string; app_metadata?: Record<string, unknown> | null };
  } = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: { http_code: 400, message: 'Invalid hook payload' } }, { status: 400 });
  }

  const user = payload.user || {};
  if (user.app_metadata?.is_crew === true) return NextResponse.json({});

  if (isDisposableEmail(user.email)) {
    return NextResponse.json({ error: { http_code: 400, message: DISPOSABLE_EMAIL_MESSAGE } }, { status: 400 });
  }

  const ip = String(payload.metadata?.ip_address || '').trim();
  if (ip) {
    const limit = await rateLimit(`signup-ip:${hashIp(ip)}`, SIGNUP_IP_LIMIT.windowSec, signupIpLimitPerHour());
    if (!limit.allowed) {
      return NextResponse.json({ error: { http_code: 429, message: SIGNUP_IP_RATE_LIMIT_MESSAGE } }, { status: 429 });
    }
  }
  return NextResponse.json({});
}
