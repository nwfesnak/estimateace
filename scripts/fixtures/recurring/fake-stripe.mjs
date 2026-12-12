// Minimal mocked Stripe client: records every call, honors idempotency keys, injectable failures.
export function makeFakeStripe(sub, opts = {}) {
  const calls = [];
  const keyed = new Map();
  let seq = 0;
  const fail = opts.fail || {};
  const stripe = {
    calls,
    sub,
    subscriptions: {
      async retrieve(id, params, ro) {
        calls.push({ fn: 'subscriptions.retrieve', id, params, ro });
        if (fail.retrieve) throw Object.assign(new Error(fail.retrieve.message || 'boom'), fail.retrieve);
        if (opts.onlyOnPlatform && ro?.stripeAccount) {
          throw Object.assign(new Error('No such subscription: ' + id), { code: 'resource_missing' });
        }
        return structuredClone(sub);
      },
      async cancel(id, params, ro) {
        calls.push({ fn: 'subscriptions.cancel', id, params, ro });
        if (fail.cancel) throw Object.assign(new Error(fail.cancel.message || 'cancel failed'), fail.cancel);
        return { id, status: 'canceled' };
      },
      async update(id, params, ro) {
        calls.push({ fn: 'subscriptions.update', id, params, ro });
        if (fail.update) throw new Error(fail.update);
        return { id };
      },
    },
    checkout: {
      sessions: {
        async create(params, ro) {
          calls.push({ fn: 'checkout.sessions.create', params, ro });
          return { id: 'cs_test_1', url: 'https://checkout.example.test/cs_test_1' };
        },
      },
    },
    prices: {
      async create(params, ro) {
        calls.push({ fn: 'prices.create', params, ro });
        if (fail.priceCreate) throw new Error(fail.priceCreate);
        const k = ro?.idempotencyKey;
        if (k && keyed.has(k)) return keyed.get(k);
        const p = { id: 'price_new_' + ++seq, ...params };
        if (k) keyed.set(k, p);
        return p;
      },
    },
    products: {
      async update(id, params, ro) {
        calls.push({ fn: 'products.update', id, params, ro });
        if (fail.productUpdate) throw new Error(fail.productUpdate);
        return { id };
      },
    },
  };
  return stripe;
}

export function item(id, priceId, productId, unit, interval = 'month', role) {
  return {
    id,
    current_period_end: Math.floor(Date.now() / 1000) + 10 * 86400,
    price: {
      id: priceId,
      product: productId,
      unit_amount: unit,
      currency: 'usd',
      recurring: { interval },
      metadata: role ? { ea_role: role } : {},
    },
  };
}

export function makeSub(items, extra = {}) {
  return {
    id: 'sub_test_1',
    status: 'active',
    metadata: { purpose: 'client_recurring_subscription', supabase_user_id: 'u1', recurring_plan_id: 'REC-1' },
    items: { data: items },
    ...extra,
  };
}
