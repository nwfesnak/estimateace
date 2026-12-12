import { NextRequest, NextResponse } from 'next/server';
import { TWO_STEP_REQUIRED, twoStepPending } from '@/lib/supabase/auth-user';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { settingsDocId } from '@/lib/appointment-reminders';
import {
  REMOVED_APPOINTMENTS_KEY,
  mergeAppointmentLists,
  sanitizeAppointmentList,
  sanitizeIdList,
} from '@/lib/appointment-sync';
import { enforceAppAccess } from '@/lib/billing-access';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { crewLimitedDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';

/**
 * Company calendar sync.
 *
 * The calendar belongs to the workspace OWNER (SETTINGS-<ownerId>.profile._appointments).
 * A crew login resolves to its owner here, so appointments a crew member saves land on the
 * owner's calendar and both of them read the same list. (Before, this route wrote to
 * SETTINGS-<signed-in user id>, which for a crew member is the crew login's own row, so the
 * owner never saw it.)
 */
async function verifyUser(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return { user: null, supabase: null, error: 'Missing or invalid Authorization header' };
  }

  const token = authHeader.split(' ')[1];
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return { user: null, supabase: null, error: 'Supabase not configured' };
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) {
    return { user: null, supabase: null, error: 'Unauthorized' };
  }

  if (twoStepPending(request, user)) return { user: null, supabase: null, error: TWO_STEP_REQUIRED };
  return { user, supabase, error: null };
}

type Ctx =
  | { denied: NextResponse }
  | {
      denied?: undefined;
      ownerId: string;
      isCrew: boolean;
      isFullRole: boolean;
      /** Owners use their own RLS-scoped client; crew use the service role (RLS blocks crew on SETTINGS). */
      db: SupabaseClient;
    };

async function resolveContext(request: NextRequest): Promise<Ctx> {
  const { user, supabase, error: authError } = await verifyUser(request);
  if (authError || !user || !supabase) {
    return { denied: NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 }) };
  }
  const paywall = await enforceAppAccess(user.id);
  if (paywall) return { denied: paywall };
  const admin = getSupabaseAdmin();
  const ws = await requireWorkspaceOwner(user.id, admin, { requireTab: 'calendar' });
  if (ws.denied) return { denied: ws.denied };
  if (ws.isCrew && !admin) {
    return {
      denied: NextResponse.json({ error: 'Server missing SUPABASE_SERVICE_ROLE_KEY.' }, { status: 503 }),
    };
  }
  return {
    ownerId: ws.ownerUserId,
    isCrew: ws.isCrew,
    isFullRole: ws.isFullRole,
    db: ws.isCrew ? (admin as SupabaseClient) : supabase,
  };
}

function profileObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Read the workspace calendar (owner or crew with the Calendar tab). */
export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveContext(request);
    if (ctx.denied) return ctx.denied;
    const { data, error } = await ctx.db
      .from('estimates')
      .select('profile')
      .eq('id', settingsDocId(ctx.ownerId))
      .eq('user_id', ctx.ownerId)
      .maybeSingle();
    if (error) {
      console.error('Appointment load error:', error);
      return NextResponse.json({ error: 'Could not load the calendar.' }, { status: 500 });
    }
    const profile = profileObject(data?.profile);
    return NextResponse.json({
      ok: true,
      appointments: sanitizeAppointmentList(profile._appointments),
      removedIds: sanitizeIdList(profile[REMOVED_APPOINTMENTS_KEY]),
    });
  } catch (err: unknown) {
    console.error('Appointment load error:', err);
    return NextResponse.json({ error: 'Failed to load appointments' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveContext(request);
    if (ctx.denied) return ctx.denied;
    const { ownerId, db, isCrew } = ctx;

    const body = await request.json();
    const incoming = sanitizeAppointmentList(body.appointments);
    const removedIds = sanitizeIdList(body.removedIds);
    // Deleting appointments is Full-access only (Limited crew can add and edit).
    if (removedIds.length > 0 && !ctx.isFullRole) return crewLimitedDeniedResponse();

    const settingsId = settingsDocId(ownerId);
    const { data: existingRow } = await db
      .from('estimates')
      .select('profile')
      .eq('id', settingsId)
      .eq('user_id', ownerId)
      .maybeSingle();
    const existing = profileObject(existingRow?.profile);
    const merged = mergeAppointmentLists({
      stored: existing._appointments,
      incoming,
      removedIds,
      previouslyRemoved: existing[REMOVED_APPOINTMENTS_KEY],
    });

    if (isCrew) {
      // A crew login only ever touches the calendar on the owner's settings. It never sends
      // its own (redacted) profile snapshot, so it cannot overwrite company settings.
      if (!existingRow) {
        return NextResponse.json(
          { error: 'The account owner has not set up the company profile yet.' },
          { status: 409 }
        );
      }
      const { error } = await db
        .from('estimates')
        .update({
          profile: {
            ...existing,
            _appointments: merged.appointments,
            [REMOVED_APPOINTMENTS_KEY]: merged.removedIds,
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', settingsId)
        .eq('user_id', ownerId);
      if (error) {
        console.error('Appointment sync error:', error);
        return NextResponse.json({ error: 'Could not save the appointment.' }, { status: 500 });
      }
      return NextResponse.json({
        ok: true,
        appointments: merged.appointments,
        removedIds: merged.removedIds,
      });
    }

    const profile = body.profile && typeof body.profile === 'object' ? body.profile : {};
    const prevPayments = existing.paymentSettings;
    const prevFee = existing.chargeCCFee;

    const { error } = await db.from('estimates').upsert({
      id: settingsId,
      user_id: ownerId,
      jobName: '__settings__',
      documentType: 'settings',
      items: [],
      profile: {
        ...existing,
        ...profile,
        // Calendar sync must not turn PayPal, Venmo, or the card-fee switch back on.
        paymentSettings:
          prevPayments && typeof prevPayments === 'object'
            ? prevPayments
            : (profile as { paymentSettings?: unknown }).paymentSettings,
        chargeCCFee: typeof prevFee === 'boolean' ? prevFee : (profile as { chargeCCFee?: unknown }).chargeCCFee,
        ccFeePercentage:
          'ccFeePercentage' in existing
            ? existing.ccFeePercentage
            : (profile as { ccFeePercentage?: unknown }).ccFeePercentage,
        _appointments: merged.appointments,
        [REMOVED_APPOINTMENTS_KEY]: merged.removedIds,
      },
      updated_at: new Date().toISOString(),
    });

    if (error) {
      console.error('Appointment sync error:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      appointments: merged.appointments,
      removedIds: merged.removedIds,
    });
  } catch (err: unknown) {
    console.error('Appointment sync error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to sync appointments' },
      { status: 500 }
    );
  }
}
