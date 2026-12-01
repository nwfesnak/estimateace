/**
 * Standard Webhooks signature check (https://www.standardwebhooks.com/), used by Supabase
 * Auth HTTP hooks. Secret format from the Supabase dashboard: "v1,whsec_<base64>".
 * signed content = `${webhook-id}.${webhook-timestamp}.${raw body}`, HMAC-SHA256 with the
 * base64-decoded secret; webhook-signature holds one or more space-separated "v1,<base64>".
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_TOLERANCE_SEC = 5 * 60;

export function standardWebhookSignature(secret: string, id: string, timestamp: string, body: string): string {
  const key = Buffer.from(secret.replace(/^v1,/, '').replace(/^whsec_/, ''), 'base64');
  return createHmac('sha256', key).update(`${id}.${timestamp}.${body}`, 'utf8').digest('base64');
}

export function verifyStandardWebhook(
  secret: string,
  headers: { get(name: string): string | null },
  body: string,
  nowMs: number = Date.now()
): { ok: true } | { ok: false; error: string } {
  const id = headers.get('webhook-id') || '';
  const ts = headers.get('webhook-timestamp') || '';
  const sigHeader = headers.get('webhook-signature') || '';
  if (!secret) return { ok: false, error: 'no secret configured' };
  if (!id || !ts || !sigHeader) return { ok: false, error: 'missing signature headers' };
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(nowMs / 1000 - tsNum) > WEBHOOK_TOLERANCE_SEC) {
    return { ok: false, error: 'timestamp outside tolerance' };
  }
  const expected = Buffer.from(standardWebhookSignature(secret, id, ts, body));
  for (const part of sigHeader.split(' ')) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    const got = Buffer.from(sig);
    if (got.length === expected.length && timingSafeEqual(got, expected)) return { ok: true };
  }
  return { ok: false, error: 'signature mismatch' };
}
