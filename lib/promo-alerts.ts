/**
 * Email the owner ONCE when the capped 6-month promo is nearly full (default: 15 of 20
 * spots claimed). Nathan approved 2026-12-01 5:03 PM ET.
 *
 * Idempotency: the alert is claimed by inserting (promo, threshold) into
 * public.promo_threshold_alerts (primary key) BEFORE sending, so parallel signups,
 * retries and both trial-start paths (/api/billing/start-trial and /api/billing/status)
 * can never send it twice. Delivery is at-most-once. If the table is missing (migration
 * not applied) nothing is sent. Recipients reuse the owner signup alert addresses
 * (PLATFORM_OWNER_ALERT_EMAIL / ADMIN_EMAIL, else the built-in defaults).
 */
import type { CardFreeOffer } from '@/lib/billing';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped service-role client
type Admin = any;

export const PROMO_ALERT_DEFAULT_THRESHOLD = 15;

/** Claimed-spot count that triggers the alert. Override with PROMO_ALERT_THRESHOLD. */
export function promoAlertThreshold(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(String(env.PROMO_ALERT_THRESHOLD || ''), 10);
  return Number.isFinite(n) && n > 0 ? n : PROMO_ALERT_DEFAULT_THRESHOLD;
}

export function buildPromoThresholdAlert(input: { promo: string; claimed: number; limit: number; now?: Date }) {
  const left = Math.max(0, input.limit - input.claimed);
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(input.now || new Date());
  const label = input.promo === '6mo' ? '6-month free' : input.promo;
  const subject = `EstimateAce: ${input.claimed} of ${input.limit} ${label} promo spots claimed`;
  const text = [
    `The ${label} promo now has ${input.claimed} of ${input.limit} spots claimed (${left} left).`,
    '',
    'When all spots are taken, new signups on that link automatically get the standard card-required free trial.',
    'To change the cap, update public.promo_limits.max_redemptions for this promo.',
    '',
    `Time: ${when} ET`,
  ].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#0f172a">${text
    .split('\n')
    .map((l) => (l ? `<p style="margin:4px 0">${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>` : ''))
    .join('')}</div>`;
  return { subject, text, html };
}

export type PromoAlertResult = { sent: boolean; skipped?: string; error?: string };

export async function maybeSendPromoThresholdAlert(
  admin: Admin,
  input: { promo: CardFreeOffer; claimed: number; limit: number },
  deps: {
    env?: Record<string, string | undefined>;
    send?: (to: string, subject: string, text: string, html: string) => Promise<{ ok: boolean; error?: string }>;
    recipients?: () => string[];
  } = {}
): Promise<PromoAlertResult> {
  const threshold = promoAlertThreshold(deps.env);
  if (!admin) return { sent: false, skipped: 'no admin client' };
  if (!(input.claimed >= threshold)) return { sent: false, skipped: 'below threshold' };
  const { error } = await admin
    .from('promo_threshold_alerts')
    .insert({ promo: input.promo, threshold, claimed_at_send: input.claimed });
  if (error) {
    if (error.code === '23505') return { sent: false, skipped: 'already sent' };
    console.warn('promo threshold alert marker unavailable (not sending):', error.message || error);
    return { sent: false, skipped: 'marker unavailable', error: error.message };
  }
  const msg = buildPromoThresholdAlert(input);
  const send =
    deps.send ||
    (async (to: string, subject: string, text: string, html: string) => {
      const { sendEmailNotification } = await import('@/lib/notifications');
      return sendEmailNotification(to, subject, text, { html });
    });
  const to = deps.recipients
    ? deps.recipients()
    : (await import('@/lib/owner-signup-alert')).getOwnerAlertEmails();
  let sent = false;
  const errors: string[] = [];
  for (const addr of to) {
    try {
      const r = await send(addr, msg.subject, msg.text, msg.html);
      if (r.ok) sent = true;
      else if (r.error) errors.push(r.error);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (!sent) console.warn('promo threshold alert email failed:', errors.join(' · '));
  return sent ? { sent: true } : { sent: false, error: errors.join(' · ') || 'no recipients' };
}
