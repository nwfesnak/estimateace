/**
 * Signed opt-out token for lifecycle emails (day-1 nudge, day-3 tip).
 * The token carries only the account id, signed with HMAC-SHA256 and domain-separated
 * ("lifecycle-unsub") so it can never be replayed as a client estimate/invoice link.
 * It does not expire: an unsubscribe link in an old email must keep working.
 */
import { createHmac, timingSafeEqual } from 'crypto';

const DOMAIN = 'lifecycle-unsub:v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string {
  const dedicated =
    (process.env.CLIENT_ACTION_SECRET || '').trim() || (process.env.OTP_PEPPER || '').trim();
  if (dedicated) return dedicated;
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  if (isProd) {
    throw new Error('CLIENT_ACTION_SECRET (or OTP_PEPPER) must be set in production for unsubscribe links.');
  }
  return 'estimateace-lifecycle-dev';
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sign(userId: string): string {
  return b64url(createHmac('sha256', secret()).update(`${DOMAIN}:${userId}`).digest());
}

export function createLifecycleUnsubscribeToken(userId: string): string {
  const id = String(userId || '').toLowerCase();
  if (!UUID_RE.test(id)) throw new Error('invalid user id');
  return `${b64url(Buffer.from(id, 'utf8'))}.${sign(id)}`;
}

export function verifyLifecycleUnsubscribeToken(
  token: string
): { ok: true; userId: string } | { ok: false } {
  const raw = String(token || '').trim();
  const [data, sig, extra] = raw.split('.');
  if (!data || !sig || extra !== undefined || raw.length > 200) return { ok: false };
  let id = '';
  try {
    id = Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return { ok: false };
  }
  if (!UUID_RE.test(id)) return { ok: false };
  const want = Buffer.from(sign(id));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false };
  return { ok: true, userId: id };
}

export function lifecycleUnsubscribeUrl(appUrl: string, userId: string): string {
  const base = String(appUrl || 'https://app.estimateace.com').trim().replace(/\/$/, '');
  return `${base}/api/lifecycle/unsubscribe?t=${encodeURIComponent(createLifecycleUnsubscribeToken(userId))}`;
}
