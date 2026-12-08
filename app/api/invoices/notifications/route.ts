import { NextRequest, NextResponse } from 'next/server';
import { crewPermissionDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';
import { crewCanWriteDocumentRow } from '@/lib/crew-tab-access';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { enforceAppAccess } from '@/lib/billing-access';
import { isInvoiceDocument } from '@/lib/invoice-reminders';
import {
  isInvoiceNotificationsPaused,
  readInvoiceNotificationState,
  withInvoiceNotificationsPaused,
} from '@/lib/invoice-notification-state';
import {
  loadInvoiceNotificationState,
  settingsRowId,
  updateSettingsProfile,
} from '@/lib/invoice-notification-state-server';

export const dynamic = 'force-dynamic';

/**
 * Per-invoice notification controls for the dashboard Invoices section.
 *
 * GET  -> { ok, state }  the workspace's per-invoice pause + last-notification map
 * POST -> { invoiceId, paused }  pause / resume automatic client reminders for one invoice
 *
 * Crew: same rule as saving / sending an invoice — the crew login needs the Invoices tab
 * (crewCanWriteDocumentRow on the invoice row). Reading needs the Invoices tab too.
 * Stored in the company SETTINGS profile JSON (no migration).
 */
async function resolveContext(request: NextRequest) {
  const { user, error: authError } = await getUserFromRequest(request);
  if (!user) {
    return { denied: NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 }) };
  }
  const paywall = await enforceAppAccess(user.id);
  if (paywall) return { denied: paywall };
  const admin = getSupabaseAdmin();
  if (!admin) {
    return {
      denied: NextResponse.json(
        { error: 'Server missing SUPABASE_SERVICE_ROLE_KEY.' },
        { status: 503 }
      ),
    };
  }
  const ws = await requireWorkspaceOwner(user.id, admin);
  if (ws.denied) return { denied: ws.denied };
  // Crew without the Invoices tab cannot see the Invoices section, so nothing to return.
  if (
    ws.isCrew &&
    !crewCanWriteDocumentRow(ws.tabAccess, { documentType: 'invoice' }, { isNew: false })
  ) {
    return { denied: crewPermissionDeniedResponse() };
  }
  return { admin, ownerUserId: ws.ownerUserId, isCrew: ws.isCrew, tabAccess: ws.tabAccess };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveContext(request);
    if (ctx.denied) return ctx.denied;
    const state = await loadInvoiceNotificationState(ctx.admin, ctx.ownerUserId);
    return NextResponse.json({ ok: true, state });
  } catch (e) {
    console.error('invoices/notifications GET:', e);
    return NextResponse.json({ error: 'Could not load notification settings.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveContext(request);
    if (ctx.denied) return ctx.denied;
    const body = await request.json().catch(() => ({}));
    const invoiceId = String(body?.invoiceId || '').trim();
    if (!invoiceId || invoiceId === settingsRowId(ctx.ownerUserId)) {
      return NextResponse.json({ error: 'invoiceId is required' }, { status: 400 });
    }
    if (typeof body?.paused !== 'boolean') {
      return NextResponse.json({ error: 'paused must be true or false' }, { status: 400 });
    }
    const paused: boolean = body.paused;

    // The invoice must exist in this workspace and be an invoice.
    const { data: row, error: rowErr } = await ctx.admin
      .from('estimates')
      .select('*')
      .eq('id', invoiceId)
      .eq('user_id', ctx.ownerUserId)
      .maybeSingle();
    if (rowErr) {
      return NextResponse.json({ error: 'Could not load the invoice.' }, { status: 500 });
    }
    if (!row) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 });
    }
    if (!isInvoiceDocument(row)) {
      return NextResponse.json({ error: 'That document is not an invoice.' }, { status: 400 });
    }
    // Same rule as saving the invoice itself (documents/save): crew need the Invoices tab.
    if (ctx.isCrew && !crewCanWriteDocumentRow(ctx.tabAccess, row as Record<string, unknown>, { isNew: false })) {
      return crewPermissionDeniedResponse();
    }

    const nowIso = new Date().toISOString();
    let savedState = null as ReturnType<typeof readInvoiceNotificationState> | null;
    const result = await updateSettingsProfile(ctx.admin, ctx.ownerUserId, (profile) => {
      const next = withInvoiceNotificationsPaused(profile, invoiceId, paused, nowIso);
      savedState = readInvoiceNotificationState(next);
      return next;
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || 'Could not save. Try again.' },
        { status: 500 }
      );
    }
    const state = savedState ?? (await loadInvoiceNotificationState(ctx.admin, ctx.ownerUserId));
    return NextResponse.json({
      ok: true,
      invoiceId,
      paused: isInvoiceNotificationsPaused(state, invoiceId),
      state,
    });
  } catch (e) {
    console.error('invoices/notifications POST:', e);
    return NextResponse.json({ error: 'Could not save notification settings.' }, { status: 500 });
  }
}
