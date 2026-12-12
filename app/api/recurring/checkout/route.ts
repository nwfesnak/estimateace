import { NextRequest, NextResponse } from 'next/server';
import { crewPermissionDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';
import { crewHasTab } from '@/lib/crew-tab-access';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  buildRecurringClientLink,
  createClientRecurringCheckout,
} from '@/lib/recurring-services';
import { enforceAppAccess } from '@/lib/billing-access';

/**
 * Contractor creates Stripe subscription Checkout for a client plan.
 * Separate from /api/billing/checkout (EstimateAce SaaS).
 */
export async function POST(request: NextRequest) {
  try {
    const { user, error } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const admin = getSupabaseAdmin();
    // Seat-aware: inactive crew never act in the owner's workspace.
    const ws = await requireWorkspaceOwner(user.id, admin, { requireFinancials: true, requireFullRole: true });
    if (ws.denied) return ws.denied;
    if (ws.isCrew && !crewHasTab(ws.tabAccess, 'recurring')) {
      return crewPermissionDeniedResponse();
    }
    const ownerUserId = ws.ownerUserId;

    const body = await request.json().catch(() => ({}));
    const planId = String(body.planId || body.id || '').trim();
    if (!planId) return NextResponse.json({ error: 'planId is required' }, { status: 400 });

    // Link-only mode: just return client subscribe URL (no Stripe session yet)
    if (body.linkOnly) {
      const clientLink = buildRecurringClientLink(ownerUserId, planId, request.url);
      return NextResponse.json({ ok: true, clientLink });
    }

    const result = await createClientRecurringCheckout({
      ownerUserId,
      planId,
      requestUrl: request.url,
      clientEmail: body.clientEmail ? String(body.clientEmail) : undefined,
    });

    if (!result.ok || !result.url) {
      return NextResponse.json(
        {
          error:
            result.code === 'card_payments_not_set_up'
              ? 'Card payments are not set up yet. Finish Stripe Connect under Profile → Payments first.'
              : result.error || 'Could not create checkout',
          code: result.code,
          clientLink: buildRecurringClientLink(ownerUserId, planId, request.url),
        },
        { status: result.code === 'card_payments_not_set_up' ? 409 : 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      url: result.url,
      mode: result.mode,
      clientLink: buildRecurringClientLink(ownerUserId, planId, request.url),
      note: 'Client recurring billing only — not EstimateAce SaaS.',
    });
  } catch (e: unknown) {
    console.error('recurring/checkout:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
