/**
 * Keep a client's live Stripe subscription in step with an edited recurring plan.
 *
 * Why this exists: Checkout builds the subscription from inline price_data, so the price the
 * client pays lives only in Stripe. Stripe Prices are immutable, so changing the plan's amount
 * means creating a NEW Price and swapping it onto the existing subscription item(s).
 *
 * Billing choice: NEXT CYCLE, no proration (proration_behavior: 'none').
 *  - The client already paid this period at the old price and agreed to it. A mid-cycle
 *    edit must never produce a surprise charge or credit.
 *  - Amount change (same interval): the new price starts on the next invoice, billing date
 *    unchanged.
 *  - Interval change: Stripe resets the billing anchor to NOW and bills immediately when the
 *    interval changes. To avoid that, we set trial_end to the end of the paid period, so the
 *    client is not charged until that date and the new schedule starts from it.
 *
 * Pure of app imports on purpose (Stripe client and request options are passed in) so it can
 * be unit tested with a mocked Stripe client.
 */
import type Stripe from 'stripe';
import { computeStripeCardFee } from '@/lib/stripe-fees';

export type RecurringInterval = 'week' | 'month' | 'year';

export type SubscriptionSyncInput = {
  planId: string;
  subscriptionId: string;
  /** Plan values BEFORE this edit */
  before: { amount: number; interval: RecurringInterval; serviceName: string };
  /** Plan values AFTER this edit */
  after: { amount: number; interval: RecurringInterval; serviceName: string };
  /**
   * The owner's current "Charge customers a credit card processing fee" setting.
   * It only decides how an EXISTING fee line is kept in step, never whether one is added or removed:
   *  - on: the existing fee line is re-priced for the new amount (2.9% + $0.30).
   *  - off: the existing fee line is left at its current dollar amount (it is never raised and
   *    never silently removed). A subscription without a fee line never gets one.
   */
  chargeProcessingFee: boolean;
};

export type SubscriptionSyncResult =
  | { ok: true; changed: false; reason: 'no_billing_change' | 'subscription_inactive' }
  | {
      ok: true;
      changed: true;
      priceId: string;
      feePriceId: string | null;
      /** ISO date the new price/schedule first bills (end of the already-paid period) */
      effectiveAt: string | null;
      intervalChanged: boolean;
    }
  | { ok: false; error: string };

/** Subscription statuses where there is nothing left to update. */
const DEAD_STATUSES = new Set(['canceled', 'incomplete_expired']);

export const SYNC_ERROR_PREFIX = "Could not update the client's Stripe subscription";

const ROLE_KEY = 'ea_role';

function cents(n: number): number {
  return Math.round(Number(n) * 100);
}

function normName(s: string): string {
  return String(s || '').trim().slice(0, 120);
}

function shortHash(s: string): string {
  // Small deterministic non-crypto hash for idempotency keys (no node:crypto import needed).
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function priceOf(item: Stripe.SubscriptionItem): Stripe.Price {
  return item.price as Stripe.Price;
}

function productIdOf(price: Stripe.Price): string | null {
  const p = price.product as string | { id?: string } | null | undefined;
  if (!p) return null;
  return typeof p === 'string' ? p : p.id || null;
}

/**
 * Work out which subscription item is the service and which is the card processing fee line
 * (Checkout adds the fee as a second item). Newer prices carry a role tag; older ones are
 * matched on the amounts the plan had before this edit, then on item order.
 */
function classifyItems(
  items: Stripe.SubscriptionItem[],
  beforeAmount: number
): { service: Stripe.SubscriptionItem; fee: Stripe.SubscriptionItem | null } | null {
  if (items.length === 0 || items.length > 2) return null;
  if (items.length === 1) return { service: items[0], fee: null };

  const tagged = (role: string) => items.find((i) => priceOf(i)?.metadata?.[ROLE_KEY] === role);
  const taggedService = tagged('service');
  const taggedFee = tagged('fee');
  if (taggedService && taggedFee && taggedService.id !== taggedFee.id) {
    return { service: taggedService, fee: taggedFee };
  }

  const oldFeeCents = cents(computeStripeCardFee(beforeAmount).feeAmount);
  const byService = items.filter((i) => priceOf(i)?.unit_amount === cents(beforeAmount));
  if (byService.length === 1) {
    return { service: byService[0], fee: items.find((i) => i.id !== byService[0].id) || null };
  }
  const byFee = items.filter((i) => priceOf(i)?.unit_amount === oldFeeCents);
  if (byFee.length === 1) {
    return { service: items.find((i) => i.id !== byFee[0].id)!, fee: byFee[0] };
  }
  // Fall back to Checkout's line item order: service first, fee second.
  return { service: items[0], fee: items[1] };
}

function stripeMessage(e: unknown): string {
  const msg = String((e as { message?: string })?.message || 'unknown error');
  return msg.slice(0, 300);
}

export async function syncSubscriptionToPlan(
  stripe: Stripe,
  input: SubscriptionSyncInput,
  opts?: Stripe.RequestOptions
): Promise<SubscriptionSyncResult> {
  const { planId, subscriptionId, before, after, chargeProcessingFee } = input;

  const amountChanged = cents(before.amount) !== cents(after.amount);
  const intervalChanged = before.interval !== after.interval;
  const nameChanged = normName(before.serviceName) !== normName(after.serviceName);
  if (!amountChanged && !intervalChanged && !nameChanged) {
    return { ok: true, changed: false, reason: 'no_billing_change' };
  }
  if (!(cents(after.amount) >= 50)) {
    return { ok: false, error: 'Amount must be at least $0.50' };
  }

  let sub: Stripe.Subscription;
  try {
    sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['items.data.price'] }, opts);
  } catch (e) {
    // resource_missing is rethrown so the caller can retry on the other Stripe account.
    if (String((e as { code?: string })?.code || '') === 'resource_missing') throw e;
    return { ok: false, error: `${SYNC_ERROR_PREFIX}: ${stripeMessage(e)}` };
  }

  if (DEAD_STATUSES.has(sub.status)) {
    // Nothing to bill any more; let the local edit through.
    return { ok: true, changed: false, reason: 'subscription_inactive' };
  }

  const items = sub.items?.data || [];

  if (!amountChanged && !intervalChanged) {
    // Name-only edit: nothing to re-bill. Keep the client's receipt name current, never block.
    const firstProduct = items[0] ? productIdOf(priceOf(items[0])) : null;
    if (firstProduct && items.length <= 2) {
      const picked0 = classifyItems(items, before.amount);
      const pid = picked0 ? productIdOf(priceOf(picked0.service)) : null;
      if (pid) await renameProduct(stripe, pid, after.serviceName, opts);
    }
    return { ok: true, changed: false, reason: 'no_billing_change' };
  }

  const picked = classifyItems(items, before.amount);
  if (!picked) {
    return {
      ok: false,
      error: `${SYNC_ERROR_PREFIX}: it has an unexpected set of charges. Nothing was changed.`,
    };
  }
  const { service, fee } = picked;
  const servicePrice = priceOf(service);
  const feePrice = fee ? priceOf(fee) : null;

  const newServiceCents = cents(after.amount);
  const newFee = computeStripeCardFee(after.amount);
  // Setting off + existing fee line: freeze the fee at what the client already pays.
  const newFeeCents =
    chargeProcessingFee || !feePrice ? cents(newFee.feeAmount) : Number(feePrice.unit_amount) || 0;
  const currentInterval = servicePrice?.recurring?.interval;

  const serviceUpToDate =
    servicePrice?.unit_amount === newServiceCents && currentInterval === after.interval;
  const feeUpToDate = !fee || (feePrice?.unit_amount === newFeeCents && feePrice?.recurring?.interval === after.interval);

  const productId = productIdOf(servicePrice);
  if (serviceUpToDate && feeUpToDate) {
    // Already billing this (e.g. a retry after a local save failed). Just keep the product name current.
    if (nameChanged && productId) await renameProduct(stripe, productId, after.serviceName, opts);
    return {
      ok: true,
      changed: true,
      priceId: servicePrice.id,
      feePriceId: feePrice?.id || null,
      effectiveAt: null,
      intervalChanged: false,
    };
  }
  if (!productId) {
    return { ok: false, error: `${SYNC_ERROR_PREFIX}: its product could not be found. Nothing was changed.` };
  }

  // Deterministic keys: a retry of the same edit against the same subscription state reuses
  // the Price instead of creating another, but A -> B -> A -> B edits stay distinct because the
  // current price ids are part of the key.
  const keyBase = shortHash(
    [
      planId,
      subscriptionId,
      servicePrice.id,
      feePrice?.id || '-',
      newServiceCents,
      newFeeCents,
      after.interval,
    ].join('|')
  );

  let newServicePriceId: string;
  let newFeePriceId: string | null = null;
  try {
    const created = await stripe.prices.create(
      {
        currency: servicePrice.currency || 'usd',
        unit_amount: newServiceCents,
        recurring: { interval: after.interval },
        product: productId,
        metadata: { [ROLE_KEY]: 'service', recurring_plan_id: planId },
      },
      { ...opts, idempotencyKey: `ea-rec-price-svc-${keyBase}` }
    );
    newServicePriceId = created.id;

    if (fee && feePrice && newFeeCents > 0) {
      const feeUnchanged =
        feePrice.unit_amount === newFeeCents && feePrice.recurring?.interval === after.interval;
      if (feeUnchanged) {
        // Fee frozen (setting off) and the schedule is not changing: leave that item alone.
        newFeePriceId = feePrice.id;
      } else {
        const feeProductId = productIdOf(feePrice);
        if (!feeProductId) throw new Error('fee product missing');
        const createdFee = await stripe.prices.create(
          {
            currency: feePrice.currency || 'usd',
            unit_amount: newFeeCents,
            recurring: { interval: after.interval },
            product: feeProductId,
            metadata: { [ROLE_KEY]: 'fee', recurring_plan_id: planId },
          },
          { ...opts, idempotencyKey: `ea-rec-price-fee-${keyBase}` }
        );
        newFeePriceId = createdFee.id;
      }
    }
  } catch (e) {
    return { ok: false, error: `${SYNC_ERROR_PREFIX}: ${stripeMessage(e)}. Nothing was changed.` };
  }

  const updateItems: Stripe.SubscriptionUpdateParams.Item[] = [
    { id: service.id, price: newServicePriceId },
  ];
  if (fee && newFeePriceId && newFeePriceId !== feePrice?.id) {
    updateItems.push({ id: fee.id, price: newFeePriceId });
  } else if (fee && !newFeePriceId) {
    // Only reachable when the fee would compute to $0 (never for amounts >= $0.50). Not the
    // owner's setting: an existing fee line is never removed because a setting is off.
    updateItems.push({ id: fee.id, deleted: true });
  }

  const params: Stripe.SubscriptionUpdateParams = {
    items: updateItems,
    // Next cycle only: no proration credits or charges for the current, already paid period.
    proration_behavior: 'none',
  };

  let effectiveAt: string | null = null;
  const periodEnds = items
    .map((i) => Number((i as { current_period_end?: number }).current_period_end))
    .filter((n) => Number.isFinite(n) && n > 0);
  const periodEnd = periodEnds.length ? Math.min(...periodEnds) : 0;
  if (intervalChanged) {
    // Changing the interval would reset the billing anchor to now and bill immediately.
    // Defer the new schedule to the end of the period the client already paid for.
    const nowSec = Math.floor(Date.now() / 1000);
    if (!periodEnd || periodEnd <= nowSec + 60) {
      return {
        ok: false,
        error: `${SYNC_ERROR_PREFIX}: the current billing period ends too soon to switch the schedule safely. Try again after the next payment. Nothing was changed.`,
      };
    }
    params.trial_end = periodEnd;
    effectiveAt = new Date(periodEnd * 1000).toISOString();
  } else if (periodEnd) {
    effectiveAt = new Date(periodEnd * 1000).toISOString();
  }
  params.metadata = { ...(sub.metadata || {}), base_amount: after.amount.toFixed(2), fee_amount: (newFeeCents / 100).toFixed(2) };
  if (nameChanged) params.metadata.service_name = normName(after.serviceName).slice(0, 200);

  try {
    await stripe.subscriptions.update(subscriptionId, params, {
      ...opts,
      idempotencyKey: `ea-rec-sub-${keyBase}`,
    });
  } catch (e) {
    return { ok: false, error: `${SYNC_ERROR_PREFIX}: ${stripeMessage(e)}. Nothing was changed.` };
  }

  if (nameChanged) await renameProduct(stripe, productId, after.serviceName, opts);

  return {
    ok: true,
    changed: true,
    priceId: newServicePriceId,
    feePriceId: newFeePriceId,
    effectiveAt,
    intervalChanged,
  };
}

/** Best effort: a stale product name on the client's receipt is cosmetic, never block on it. */
async function renameProduct(
  stripe: Stripe,
  productId: string,
  serviceName: string,
  opts?: Stripe.RequestOptions
) {
  try {
    await stripe.products.update(productId, { name: normName(serviceName) || 'Recurring service' }, opts);
  } catch (e) {
    console.warn('recurring product rename failed:', stripeMessage(e));
  }
}
