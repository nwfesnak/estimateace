import { NextRequest, NextResponse } from 'next/server';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getStripe } from '@/lib/stripe-server';
import { AI_PACKS } from '@/lib/ai-allowance';
import { AI_PACK_PURPOSE, grantAiPackFromCheckout } from '@/lib/ai-packs';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/ai-pack/sync  { sessionId }
 * Called on the Checkout success redirect so the credits show up even if the webhook is
 * slow. Same idempotent grant as the webhook (credited exactly once per session).
 */
export async function POST(request: NextRequest) {
  try {
    const { user, error: authError } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const sessionId = String((body as { sessionId?: unknown })?.sessionId || '').trim();
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return NextResponse.json({ error: 'Invalid session.' }, { status: 400 });
    const stripe = getStripe();
    if (!stripe) return NextResponse.json({ error: 'Payments are not available right now.' }, { status: 503 });

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const owner = String(session.metadata?.supabase_user_id || session.client_reference_id || '');
    if (session.metadata?.purpose !== AI_PACK_PURPOSE || owner !== user.id) {
      return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    }
    const result = await grantAiPackFromCheckout(session);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, pending: true, message: 'Payment received. Your credits will appear in a minute.' },
        { status: 202 }
      );
    }
    return NextResponse.json({ ok: true, packKey: result.packKey, short: AI_PACKS[result.packKey].short });
  } catch (e) {
    console.error('billing/ai-pack/sync:', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, pending: true, message: 'Payment received. Your credits will appear in a minute.' }, { status: 202 });
  }
}
