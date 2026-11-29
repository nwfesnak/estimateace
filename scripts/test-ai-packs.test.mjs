// Run: npm run test:ai-packs — one-time AI top-up packs (Phase 2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const P = await jiti.import(path.join(root, 'lib/ai-packs.ts'));
const B = await jiti.import(path.join(root, 'lib/billing-sync.ts'));
const N = await jiti.import(path.join(root, 'lib/native-app-server.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const session = (o = {}) => ({
  id: 'cs_test_1',
  mode: 'payment',
  payment_status: 'paid',
  currency: 'usd',
  amount_total: 1199,
  client_reference_id: 'user-1',
  payment_intent: 'pi_1',
  metadata: { purpose: 'ai_pack', pack_key: 'credits_500', supabase_user_id: 'user-1', saas_billing: 'false' },
  ...o,
});
const adminWith = (result) => {
  const calls = [];
  return { calls, rpc: async (name, args) => (calls.push({ name, args }), result) };
};
const deps = (admin) => ({
  admin,
  allowancePeriodStart: async () => '2026-11-14',
  receptionistPeriodStart: async () => '2026-11-20',
});

test('paid credit pack session → credited once to the current wallet period', async () => {
  const admin = adminWith({ data: true, error: null });
  const r = await P.grantAiPackFromCheckout(session(), deps(admin));
  assert.deepEqual(r, { ok: true, granted: true, packKey: 'credits_500', periodStart: '2026-11-14' });
  assert.deepEqual(admin.calls[0], {
    name: 'ai_pack_grant',
    args: {
      p_session_id: 'cs_test_1',
      p_user_id: 'user-1',
      p_pack_key: 'credits_500',
      p_period_start: '2026-11-14',
      p_credits: { ai_credits: 500 },
      p_amount_cents: 1199,
      p_payment_intent_id: 'pi_1',
    },
  });
  // Stripe retry / success-page sync of the same session: DB says already granted.
  const again = await P.grantAiPackFromCheckout(session(), deps(adminWith({ data: false, error: null })));
  assert.equal(again.ok && again.granted, false);
});

test('+1,500 pack credits the wallet; receptionist pack uses the add-on period', async () => {
  const a = adminWith({ data: true, error: null });
  await P.grantAiPackFromCheckout(
    session({ amount_total: 3499, metadata: { purpose: 'ai_pack', pack_key: 'credits_1500', supabase_user_id: 'user-1' } }),
    deps(a)
  );
  assert.deepEqual(a.calls[0].args.p_credits, { ai_credits: 1500 });
  const r = adminWith({ data: true, error: null });
  await P.grantAiPackFromCheckout(
    session({ amount_total: 1999, metadata: { purpose: 'ai_pack', pack_key: 'receptionist_50', supabase_user_id: 'user-1' } }),
    deps(r)
  );
  assert.deepEqual(r.calls[0].args.p_credits, { receptionist_minutes: 50 });
  assert.equal(r.calls[0].args.p_period_start, '2026-11-20');
});

test('never credits unpaid, wrong-mode, wrong-amount or foreign sessions', async () => {
  for (const bad of [
    session({ payment_status: 'unpaid' }),
    session({ mode: 'subscription' }),
    session({ amount_total: 100 }),
    session({ currency: 'eur' }),
    session({ metadata: { purpose: 'job_payment' } }),
    session({ metadata: { purpose: 'ai_pack', pack_key: 'free_1000', supabase_user_id: 'u' } }),
    session({ client_reference_id: null, metadata: { purpose: 'ai_pack', pack_key: 'credits_500' } }),
    // retired per-item packs are never credited
    session({ amount_total: 799, metadata: { purpose: 'ai_pack', pack_key: 'photo_25', supabase_user_id: 'user-1' } }),
  ]) {
    const admin = adminWith({ data: true, error: null });
    const r = await P.grantAiPackFromCheckout(bad, deps(admin));
    assert.equal(r.ok, false);
    assert.equal(r.retry, false);
    assert.equal(admin.calls.length, 0);
  }
});

test('DB error (e.g. migration not applied) → retryable so Stripe redelivers', async () => {
  const r = await P.grantAiPackFromCheckout(session(), deps(adminWith({ data: null, error: { message: 'function ai_pack_grant does not exist' } })));
  assert.equal(r.ok, false);
  assert.equal(r.retry, true);
  const wh = src('app/api/billing/webhook/route.ts');
  assert.match(wh, /if \(pack\.retry\) throw new Error/);
});

test('checkout: one-time payment, web only, owner only, no promo codes, no subscription', () => {
  const s = src('app/api/billing/ai-pack/route.ts');
  const post = s.indexOf('export async function POST');
  const guard = s.indexOf('refuseInAppPurchase(request)', post);
  assert.ok(guard > post && guard - post < 250, 'store-app guard is the first thing in POST');
  assert.match(s, /mode: 'payment'/);
  assert.doesNotMatch(s, /subscription_data|mode: 'subscription'/);
  assert.match(s, /allow_promotion_codes: false/);
  assert.match(s, /line_items: \[\{ price: priceId, quantity: 1 \}\]/);
  // No Stripe price configured yet (proposed credit packs) → 503 coming soon, no Checkout.
  const iGuard = s.indexOf('if (!priceId)');
  assert.ok(iGuard > 0 && iGuard < s.indexOf('checkout.sessions.create'));
  assert.match(s, /Adding credits is coming soon/);
  assert.match(s, /crew_members/);
  assert.match(s, /requiresReceptionistAddon && !receptionistAddonHasAccess/);
  assert.match(s, /billing=ai_pack_success&session_id=\{CHECKOUT_SESSION_ID\}/);
  assert.deepEqual(P.aiPackCheckoutMetadata('u1', 'credits_1500'), {
    purpose: 'ai_pack',
    pack_key: 'credits_1500',
    supabase_user_id: 'u1',
    saas_billing: 'false',
  });
});

test('store apps (EstimateAce UA) are refused before any purchase', async () => {
  const native = new Request('https://app.estimateace.com/api/billing/ai-pack', {
    method: 'POST',
    headers: { 'user-agent': 'Mozilla/5.0 (iPhone) EstimateAceApp' },
  });
  const res = N.refuseInAppPurchase(native);
  assert.equal(res.status, 403);
  assert.equal(N.refuseInAppPurchase(new Request('https://app.estimateace.com/x', { headers: { 'user-agent': 'Mozilla/5.0' } })), null);
});

test('webhook: pack branch runs first and never reaches the SaaS subscription code', () => {
  const s = src('app/api/billing/webhook/route.ts');
  const iPack = s.indexOf('session.metadata?.purpose === AI_PACK_PURPOSE');
  const iJob = s.indexOf("session.metadata?.purpose === 'job_payment'");
  const iSaas = s.indexOf('upsertSubscriptionFromStripe(sub, userId');
  assert.ok(iPack > 0 && iPack < iJob && iJob < iSaas);
  assert.match(s, /case 'checkout\.session\.async_payment_succeeded':/);
});

test('promo / card-free trial is never canceled by a Stripe sync after buying a pack', () => {
  const future = new Date(Date.now() + 90 * 864e5).toISOString();
  assert.equal(B.isCardFreeTrialRow({ status: 'trialing', stripe_subscription_id: null, trial_ends_at: future }), true);
  assert.equal(B.isCardFreeTrialRow({ status: 'trialing', stripe_subscription_id: 'sub_1', trial_ends_at: future }), false);
  assert.equal(B.isCardFreeTrialRow({ status: 'trialing', stripe_subscription_id: null, trial_ends_at: '2020-01-01T00:00:00Z' }), false);
  assert.equal(B.isCardFreeTrialRow({ status: 'active', stripe_subscription_id: null, trial_ends_at: future }), false);
  const s = src('lib/billing-sync.ts');
  const guard = s.indexOf('if (!sub && isCardFreeTrialRow(row))');
  const cancel = s.indexOf("status: 'canceled',");
  assert.ok(guard > 0 && guard < cancel, 'guard runs before the cancel fallback');
});

test('UI: Add wired to Checkout on the web; out-of-credits opens the pack choices; success page syncs', () => {
  const ui = src('components/AiUsage.tsx');
  assert.match(ui, /export const AI_PACK_PURCHASE_ENABLED = true;/);
  const page = src('app/page.tsx');
  assert.match(page, /fetch\('\/api\/billing\/ai-pack', \{/);
  assert.match(page, /onBuyPack=\{\(k\) => void startAiPackCheckout\(k\)\}/);
  assert.match(page, /onAddCredits=\{openAiAddCredits\}/);
  assert.match(page, /getElementById\('ai-add-credits'\)/);
  assert.match(ui, /id="ai-add-credits"/);
  assert.match(ui, /AI_PACK_PURCHASE_ENABLED && p\.purchasable !== false/);
  assert.match(page, /billingParam === 'ai_pack_success'/);
  assert.match(page, /fetch\('\/api\/billing\/ai-pack\/sync'/);
  // Store app never calls checkout from the client either.
  assert.match(page, /if \(isNativeApp\(\)\) \{\s*showMessage\(NATIVE_MANAGE_PLAN_TEXT\);/);
});
