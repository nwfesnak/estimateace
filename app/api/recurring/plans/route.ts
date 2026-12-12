import { NextRequest, NextResponse } from 'next/server';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  createRecurringPlan,
  listRecurringPlans,
  updateRecurringPlan,
  cancelClientRecurringSubscription,
  restoreCanceledRecurringInPlace,
  restoreRecurringPlanFromArchive,
  deleteArchivedRecurringPlan,
  pauseClientRecurringPayments,
  resumeClientRecurringPayments,
  buildRecurringClientLink,
  intervalLabel,
  type RecurringInterval,
} from '@/lib/recurring-services';
import { enforceAppAccess } from '@/lib/billing-access';
import { getRestrictedCrewAccess } from '@/lib/crew-access';
import { maskMoneyDeep } from '@/lib/crew-redaction';
import { crewLimitedDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';

/**
 * Seat-aware workspace owner. Inactive crew are already refused by enforceAppAccess;
 * as a second line they resolve to their own (empty) workspace, never the owner's.
 */


/** List recurring client service plans (not EstimateAce SaaS). */
export async function GET(request: NextRequest) {
  try {
    const { user, error } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const ws = await requireWorkspaceOwner(user.id, getSupabaseAdmin(), {
      requireTab: ['recurring', 'reports'],
    });
    if (ws.denied) return ws.denied;
    const ownerId = ws.ownerUserId;
    let plans = await listRecurringPlans(ownerId);
    // Restricted crew: recurring amounts are pricing / financial data.
    {
      const admin = getSupabaseAdmin();
      const restricted = admin ? await getRestrictedCrewAccess(admin, user.id) : null;
      if (restricted) plans = maskMoneyDeep(plans);
    }
    return NextResponse.json({
      ok: true,
      plans,
      note: 'These bill your clients only. Separate from EstimateAce monthly/yearly subscription.',
    });
  } catch (e: any) {
    console.error('recurring/plans GET:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

/** Create a new client recurring plan. */
export async function POST(request: NextRequest) {
  try {
    const { user, error } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const ws = await requireWorkspaceOwner(user.id, getSupabaseAdmin(), { requireTab: 'recurring' });
    if (ws.denied) return ws.denied;
    const ownerId = ws.ownerUserId;
    const body = await request.json().catch(() => ({}));
    const interval = (['week', 'month', 'year'].includes(body.interval)
      ? body.interval
      : 'month') as RecurringInterval;

    const result = await createRecurringPlan(ownerId, {
      serviceName: String(body.serviceName || '').trim(),
      clientName: String(body.clientName || '').trim(),
      clientEmail: String(body.clientEmail || '').trim(),
      clientPhone: String(body.clientPhone || '').trim(),
      address: String(body.address || '').trim(),
      city: String(body.city || '').trim(),
      state: String(body.state || '').trim(),
      zipCode: String(body.zipCode || '').trim(),
      amount: Number(body.amount),
      interval,
      description: String(body.description || '').trim(),
      companyName: String(body.companyName || '').trim(),
      companyEmail: String(body.companyEmail || '').trim(),
      companyPhone: String(body.companyPhone || '').trim(),
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    // Customer pay links are owner / full-access crew only (see crewMayHandleClientMoney).
    {
      const admin = getSupabaseAdmin();
      const restricted = admin ? await getRestrictedCrewAccess(admin, user.id) : null;
      if (restricted) return NextResponse.json({ ok: true, plan: maskMoneyDeep(result.plan), clientLink: null });
    }
    const clientLink = buildRecurringClientLink(ownerId, result.plan.id, request.url);
    return NextResponse.json({ ok: true, plan: result.plan, clientLink });
  } catch (e: any) {
    console.error('recurring/plans POST:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

/** Update or cancel a plan. Body: { id, action?: 'cancel' | 'update' | 'pause' | 'resume' | 'restore' | 'delete', ...fields } */
export async function PATCH(request: NextRequest) {
  try {
    const { user, error } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;

    const ws = await requireWorkspaceOwner(user.id, getSupabaseAdmin(), { requireTab: 'recurring' });
    if (ws.denied) return ws.denied;
    const ownerId = ws.ownerUserId;
    const body = await request.json().catch(() => ({}));
    {
      // Restricted crew only see a redacted amount: never let that placeholder save.
      const admin = getSupabaseAdmin();
      const restricted = admin ? await getRestrictedCrewAccess(admin, user.id) : null;
      if (restricted && body && typeof body === 'object' && !(Number(body.amount) > 0)) {
        delete body.amount;
      }
    }
    // Treat missing action as field update (edit plan)
    const action = String(body.action || 'update').trim().toLowerCase() || 'update';
    // Canceling or deleting a client's plan is Full-access only (Limited crew can add and edit plans).
    if ((action === 'cancel' || action === 'delete') && !ws.isFullRole) {
      return crewLimitedDeniedResponse();
    }
    const id = String(body.id || body.planId || body.archiveId || '').trim();

    // restore: REC-* plans restore in place; INV-REC-* legacy archive rows still supported
    if (action === 'restore') {
      const restoreId = String(body.id || body.planId || body.archiveId || '').trim();
      if (!restoreId) {
        return NextResponse.json(
          { error: 'id is required to restore a canceled recurring plan' },
          { status: 400 }
        );
      }
      // New path: canceled plan still lives as REC-* under Recurring → Archive
      if (/^REC-/i.test(restoreId) || !/^INV-REC-/i.test(restoreId)) {
        const inPlace = await restoreCanceledRecurringInPlace(ownerId, restoreId);
        if (inPlace.ok) {
          return NextResponse.json({
            ok: true,
            plan: inPlace.plan || null,
            planId: inPlace.plan?.id || restoreId,
            message:
              'Plan restored from Recurring Archive as a draft. Re-send approval if the client needs to approve again.',
          });
        }
        // Fall through to legacy INV-REC archive restore when plan row is missing
        if (!String(inPlace.error || '').toLowerCase().includes('not found')) {
          return NextResponse.json({ error: inPlace.error || 'Could not restore' }, { status: 400 });
        }
      }
      const result = await restoreRecurringPlanFromArchive(ownerId, restoreId);
      if (!result.ok) {
        return NextResponse.json({ error: result.error || 'Could not restore' }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        plan: result.plan || null,
        planId: result.planId || result.plan?.id || null,
        message:
          'Plan restored to Recurring Charges as a draft. Re-send approval if the client needs to approve again.',
      });
    }

    if (!id) {
      return NextResponse.json(
        { error: 'id is required (recurring plan id, e.g. REC-…)' },
        { status: 400 }
      );
    }

    if (action === 'cancel') {
      const result = await cancelClientRecurringSubscription(ownerId, id);
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error || 'Could not cancel' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        plan: result.plan ?? null,
        message:
          'Plan canceled and moved to Recurring → Archive (and Reports → Recurring → Archive). It is not a paid invoice.',
      });
    }

    if (action === 'delete') {
      const result = await deleteArchivedRecurringPlan(ownerId, id);
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error || 'Could not delete' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        message: 'Archived plan permanently deleted.',
      });
    }

    if (action === 'pause') {
      const result = await pauseClientRecurringPayments(ownerId, id);
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error || 'Could not turn off payments' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        plan: result.plan || null,
        message: 'Payments turned off. Plan stays under Recurring — Payments off.',
      });
    }

    if (action === 'resume') {
      const result = await resumeClientRecurringPayments(ownerId, id);
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error || 'Could not turn payments back on' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        plan: result.plan || null,
        message: 'Payments turned back on.',
      });
    }

    // Default: field update (edit plan details). Status is never settable here: it only changes
    // through the explicit pause / resume / cancel / restore actions and the Stripe webhooks.
    if (body.status !== undefined) {
      return NextResponse.json(
        {
          error:
            'Status cannot be set when editing a plan. Use the Turn off payments, Turn on payments or Cancel buttons.',
        },
        { status: 400 }
      );
    }
    const patch: any = {};
    if (body.serviceName != null) patch.serviceName = String(body.serviceName).trim();
    if (body.clientName != null) patch.clientName = String(body.clientName).trim();
    if (body.clientEmail != null) {
      const em = String(body.clientEmail).trim().toLowerCase().replace(/\s+/g, '');
      if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
        return NextResponse.json(
          { error: 'Client email looks invalid. Use a full address like name@email.com' },
          { status: 400 }
        );
      }
      patch.clientEmail = em;
    }
    if (body.clientPhone != null) patch.clientPhone = String(body.clientPhone).trim();
    if (body.address != null) patch.address = String(body.address).trim();
    if (body.city != null) patch.city = String(body.city).trim();
    if (body.state != null) patch.state = String(body.state).trim();
    if (body.zipCode != null) patch.zipCode = String(body.zipCode).trim();
    if (body.amount != null) {
      const amt = Number(body.amount);
      if (!Number.isFinite(amt) || amt < 0.5) {
        return NextResponse.json({ error: 'Amount must be at least $0.50' }, { status: 400 });
      }
      patch.amount = amt;
    }
    if (body.interval != null) {
      if (!['week', 'month', 'year'].includes(body.interval)) {
        return NextResponse.json({ error: 'Interval must be week, month, or year' }, { status: 400 });
      }
      patch.interval = body.interval;
    }
    if (body.description != null) patch.description = String(body.description).trim();

    if (Object.keys(patch).length === 0) {
      return NextResponse.json(
        { error: 'Nothing to update. Pass fields or action=pause|resume|cancel|restore|delete.' },
        { status: 400 }
      );
    }

    const result = await updateRecurringPlan(ownerId, id, patch);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    const sync = result.billingSync;
    let message = 'Plan updated.';
    if (sync) {
      const when = sync.effectiveAt
        ? new Date(sync.effectiveAt).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: 'UTC',
          })
        : 'their next billing date';
      message = `Plan updated. The client's subscription now bills $${result.plan.amount.toFixed(2)} ${intervalLabel(
        result.plan.interval
      )}, starting ${when}. The current period is not changed or refunded.`;
    }
    return NextResponse.json({
      ok: true,
      plan: result.plan,
      message,
      billingUpdated: !!sync,
    });
  } catch (e: unknown) {
    console.error('recurring/plans PATCH:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
