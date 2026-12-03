import type Stripe from 'stripe';

/**
 * Signing secrets accepted by /api/payments/connect/webhook.
 *
 * Stripe cannot change an existing endpoint from "Your account" to
 * "Events on Connected accounts", so the same URL may have two endpoints:
 *   - STRIPE_CONNECT_WEBHOOK_SECRET — existing endpoint (platform / "Your account")
 *   - STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET — new endpoint for connected-account events
 * Try each secret that is set; accept the first that verifies. Whitespace-only is ignored.
 * 503 only when none is set (and the route has no Stripe client).
 */
export const CONNECT_WEBHOOK_SECRET_ENVS = [
  'STRIPE_CONNECT_WEBHOOK_SECRET',
  'STRIPE_CONNECT_ACCOUNTS_WEBHOOK_SECRET',
] as const;

/** Unique, non-empty signing secrets currently set, in the order above. */
export function connectWebhookSecrets(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of CONNECT_WEBHOOK_SECRET_ENVS) {
    const value = String(env[key] || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export type ConnectWebhookVerify =
  | { ok: true; event: Stripe.Event }
  | { ok: false; reason: 'not_configured' | 'invalid_signature'; error?: string };

/** Verify a Connect webhook payload against every configured signing secret. */
export function constructConnectWebhookEvent(
  stripe: Pick<Stripe, 'webhooks'>,
  body: string,
  signature: string,
  env: NodeJS.ProcessEnv = process.env
): ConnectWebhookVerify {
  const secrets = connectWebhookSecrets(env);
  if (secrets.length === 0) return { ok: false, reason: 'not_configured' };
  let lastError = 'No signatures found matching the expected signature for payload.';
  for (const secret of secrets) {
    try {
      return { ok: true, event: stripe.webhooks.constructEvent(body, signature, secret) };
    } catch (err: unknown) {
      lastError = (err as Error)?.message || lastError;
    }
  }
  return { ok: false, reason: 'invalid_signature', error: lastError };
}
