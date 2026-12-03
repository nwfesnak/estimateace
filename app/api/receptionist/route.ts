import { NextRequest, NextResponse } from 'next/server';
import { TWO_STEP_REQUIRED, twoStepPending } from '@/lib/supabase/auth-user';
import { createClient } from '@supabase/supabase-js';
import { getXaiApiKey, getXaiChatModel, reasoningEffortFields } from '@/lib/xai-config';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { enforceAppAccess, workspaceOwnerId } from '@/lib/billing-access';
import { reserveAiAllowance, withAiAllowanceRefund } from '@/lib/ai-allowance-store';
import { crewPermissionDeniedResponse, requireWorkspaceOwner } from '@/lib/workspace';
import { reserveAiQuota } from '@/lib/rate-limit';
import { normalizeReceptionistInput, RECEPTIONIST_MAX_TOKENS } from '@/lib/receptionist-input';
import { normalizeForwardNumberInput } from '@/lib/phone-forward';
import {
  normalizeReceptionistConfig,
  toPublicReceptionistConfig,
} from '@/lib/receptionist-config';
import { loadReceptionistConfig, saveReceptionistConfig } from '@/lib/receptionist-store';
import {
  loadReceptionistBilling,
  receptionistAddonHasAccess,
  receptionistAddonPaymentRequiredPayload,
  RECEPTIONIST_ADDON_AMOUNT_DISPLAY,
  resolveReceptionistAddonAccess,
  syncReceptionistAddonForUser,
} from '@/lib/receptionist-billing';

async function verifyUser(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return { user: null, error: 'Missing or invalid Authorization header' };
  }
  const token = authHeader.split(' ')[1];
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  if (!supabaseUrl || !supabaseAnonKey) {
    return { user: null, error: 'Supabase not configured' };
  }
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return { user: null, error: 'Unauthorized' };
  if (twoStepPending(request, user)) return { user: null, error: TWO_STEP_REQUIRED };
  return { user, error: null };
}

/**
 * GET /api/receptionist — public config + phone number (no Twilio secrets)
 */
export async function GET(request: NextRequest) {
  try {
    const { user, error: authError } = await verifyUser(request);
    if (!user) {
      return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    }
    const admin = getSupabaseAdmin();
    const ws = await requireWorkspaceOwner(user.id, admin, { requireTab: 'receptionist' });
    if (ws.denied) return ws.denied;
    const targetUserId = ws.ownerUserId;
    let businessName = '';
    if (admin) {
      const { data } = await admin
        .from('estimates')
        .select('profile')
        .eq('id', `SETTINGS-${targetUserId}`)
        .maybeSingle();
      const profile = (data?.profile || {}) as any;
      businessName = String(profile.company || '');
    }
    const config = await loadReceptionistConfig(targetUserId, businessName);
    let billing = await loadReceptionistBilling(targetUserId);
    // Entitlement only from server-only storage (Stripe webhook / Stripe sync).
    let addonActive = receptionistAddonHasAccess(billing);

    // After Stripe pay, webhook can lag — sync from Stripe so UI shows Subscribed.
    // An existing phone number is not a subscription. Unpaid accounts must still be able to pay.
    if (!addonActive && !ws.isCrew) {
      try {
        const synced = await syncReceptionistAddonForUser(targetUserId);
        billing = synced.billing || billing;
        addonActive = synced.active;
      } catch (e) {
        console.warn('receptionist GET sync:', e);
      }
    }

    return NextResponse.json({
      ok: true,
      config: toPublicReceptionistConfig(config),
      phoneNumber: config.twilio?.phoneNumber || null,
      status: config.status,
      addonActive,
      subscribed: addonActive,
      addonAmountDisplay: RECEPTIONIST_ADDON_AMOUNT_DISPLAY,
      billing: {
        status: billing.status || null,
        currentPeriodEnd: billing.currentPeriodEnd || null,
        cancelAtPeriodEnd: Boolean(billing.cancelAtPeriodEnd),
      },
    });
  } catch (e: unknown) {
    console.error('receptionist GET:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

/**
 * PATCH /api/receptionist — update branding / hours / transfer / afterHours / enabled
 */
export async function PATCH(request: NextRequest) {
  try {
    const { user, error: authError } = await verifyUser(request);
    if (!user) {
      return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    }
    const ws = await requireWorkspaceOwner(user.id, undefined, { requireTab: 'receptionist' });
    if (ws.denied) return ws.denied;
    if (ws.isCrew) return crewPermissionDeniedResponse();
    const body = await request.json().catch(() => ({}));
    // Owner/cell handoff number: US or Canada only (international / premium numbers
    // would be dialed on the platform's Twilio account).
    let transferNumberInput: string | undefined;
    if (body.transferNumber !== undefined) {
      const checked = normalizeForwardNumberInput(body.transferNumber);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error, code: 'invalid_forward_number' }, { status: 400 });
      }
      transferNumberInput = checked.value;
    }
    const current = await loadReceptionistConfig(user.id);
    const next = normalizeReceptionistConfig(
      {
        ...current,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
        branding: {
          ...current.branding,
          ...(body.branding && typeof body.branding === 'object' ? body.branding : {}),
        },
        services: Array.isArray(body.services) ? body.services.map(String) : current.services,
        serviceArea:
          body.serviceArea !== undefined ? String(body.serviceArea) : current.serviceArea,
        hours: body.hours && typeof body.hours === 'object'
          ? {
              timezone: String(body.hours.timezone || current.hours.timezone),
              weekly: { ...current.hours.weekly, ...(body.hours.weekly || {}) },
            }
          : current.hours,
        transferNumber:
          transferNumberInput !== undefined ? transferNumberInput : current.transferNumber,
        publicBusinessNumber:
          body.publicBusinessNumber !== undefined
            ? String(body.publicBusinessNumber)
            : current.publicBusinessNumber,
        afterHours: body.afterHours || current.afterHours,
        // The AI line is assigned by the server (receptionist_accounts) and can't be edited here.
        twilio: current.twilio,
      },
      user.id,
      current.branding.businessName
    );

    if (body.phoneNumber !== undefined) {
      const edited = String(body.phoneNumber || '').replace(/\D/g, '');
      const assigned = String(current.twilio?.phoneNumber || '').replace(/\D/g, '');
      if (edited && edited !== assigned) {
        return NextResponse.json(
          { error: 'The AI line number is assigned by EstimateAce and cannot be changed here.' },
          { status: 400 }
        );
      }
    }

    // Can't enable without a provisioned number
    if (next.enabled && !next.twilio?.phoneNumber) {
      return NextResponse.json(
        {
          error: 'No AI phone number yet. Tap Enable receptionist to provision a Twilio line first.',
        },
        { status: 400 }
      );
    }

    if (next.enabled) {
      const { entitled } = await resolveReceptionistAddonAccess(user.id);
      if (!entitled) {
        next.enabled = false;
        if (next.twilio?.phoneNumber) next.status = 'disabled';
        // Turning OFF (and other field updates) may still be saved; never persist enabled:true.
        await saveReceptionistConfig(user.id, next);
        return NextResponse.json(
          {
            ...receptionistAddonPaymentRequiredPayload(),
            config: toPublicReceptionistConfig(next),
            phoneNumber: next.twilio?.phoneNumber || null,
            status: next.status,
          },
          { status: 402 }
        );
      }
    }

    if (next.enabled && next.twilio?.phoneNumber) next.status = 'active';
    if (!next.enabled && next.twilio?.phoneNumber) next.status = 'disabled';

    await saveReceptionistConfig(user.id, next);
    return NextResponse.json({
      ok: true,
      config: toPublicReceptionistConfig(next),
      phoneNumber: next.twilio?.phoneNumber || null,
      status: next.status,
    });
  } catch (e: unknown) {
    console.error('receptionist PATCH:', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

/**
 * POST /api/receptionist
 * Simulates an AI receptionist call turn or summarizes a full conversation.
 *
 * body: {
 *   mode: 'reply' | 'summarize',
 *   company, knowledgeBase, greeting, languages,
 *   transcript: string,  // full conversation so far
 *   callerMessage?: string, // latest caller line (reply mode)
 *   urgentKeywords?: string,
 * }
 */
async function handlePost(request: NextRequest) {
  try {
    const { user, error: authError } = await verifyUser(request);
    if (!user) {
      return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    }

    // Same gates as the other AI routes: active subscription / trial (or an active crew
    // seat), then the $49.99/mo receptionist add-on, then the per-account daily AI quota.
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;
    const ws = await requireWorkspaceOwner(user.id, undefined, { requireTab: 'receptionist' });
    if (ws.denied) return ws.denied;
    const { entitled } = await resolveReceptionistAddonAccess(ws.ownerUserId);
    if (!entitled) {
      return NextResponse.json(receptionistAddonPaymentRequiredPayload(), { status: 402 });
    }
    {
      const quota = await reserveAiQuota(await workspaceOwnerId(user.id), 'ai');
      if (quota) return quota;
    }
    {
      const over = await reserveAiAllowance(request, await workspaceOwnerId(user.id), 'receptionist_message');
      if (over) return over;
    }

    const body = await request.json().catch(() => ({}));
    const {
      mode,
      company,
      knowledgeBase,
      greeting,
      languages,
      transcript,
      callerMessage,
      urgentKeywords,
    } = normalizeReceptionistInput(body);

    const apiKey = getXaiApiKey();
    if (!apiKey) {
      return NextResponse.json(
        { error: 'GROK_API_KEY is missing. Add it in Vercel Environment Variables.' },
        { status: 500 }
      );
    }

    const model = getXaiChatModel();
    const langList = languages.join(', ') || 'en';

    let system = '';
    let userContent = '';

    if (mode === 'reply') {
      system = `You are a warm, professional AI phone receptionist for "${company}", a contractor / field service business.
Speak naturally and concisely (1–3 short sentences), like a real front desk person — never say you are an AI unless asked.
You answer business questions ONLY from the knowledge base below (and general courtesy). If you don't know, offer to take a message and have the owner call back.
You can offer to schedule appointments or take a message with name, phone, address, and what they need.
Match the caller's language when possible. Supported languages: ${langList}.
Business greeting style: ${greeting || 'Friendly professional'}

KNOWLEDGE BASE:
${knowledgeBase || '(empty — take a message and offer a callback)'}

Urgent keywords to watch for: ${urgentKeywords}`;

      userContent = `Conversation so far:
${transcript || '(call just started)'}

Caller just said: "${callerMessage || 'Hello'}"

Reply as the receptionist (spoken words only, no stage directions).`;
    } else {
      system = `You analyze a phone conversation with a contractor's AI receptionist.
Return ONLY valid JSON (no markdown) with this shape:
{
  "callerName": "string or Unknown",
  "callerPhone": "string or empty",
  "summary": "2-4 sentence summary of what the caller wants",
  "actionItems": ["short task 1", "task 2"],
  "urgent": true/false,
  "spam": true/false,
  "language": "en|es|fr|...",
  "suggestedAppointment": "YYYY-MM-DD HH:mm or empty if none discussed"
}
Mark urgent if the caller has an emergency or matches urgency. Mark spam if sales/scam/robocall.`;

      userContent = `Company: ${company}
Urgent keywords: ${urgentKeywords}

Full transcript:
${transcript || '(empty)'}`;
    }

    const res = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: mode === 'summarize' ? 0.2 : 0.5,
        max_tokens: RECEPTIONIST_MAX_TOKENS[mode],
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userContent },
        ],
        ...reasoningEffortFields(model),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error('receptionist xAI error:', res.status, errText);
      return NextResponse.json(
        { error: 'AI receptionist failed. Try again in a moment.' },
        { status: 502 }
      );
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim() || '';

    if (mode === 'reply') {
      return NextResponse.json({ reply: content.replace(/^["']|["']$/g, '') });
    }

    // Parse summarize JSON
    let parsed: Record<string, unknown> = {};
    try {
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : content);
    } catch {
      parsed = {
        callerName: 'Unknown',
        callerPhone: '',
        summary: content.slice(0, 800) || 'Caller left a message.',
        actionItems: ['Review call transcript'],
        urgent: false,
        spam: false,
        language: 'en',
        suggestedAppointment: '',
      };
    }

    return NextResponse.json({
      callerName: String(parsed.callerName || 'Unknown'),
      callerPhone: String(parsed.callerPhone || ''),
      summary: String(parsed.summary || ''),
      actionItems: Array.isArray(parsed.actionItems)
        ? parsed.actionItems.map(String)
        : [],
      urgent: !!parsed.urgent,
      spam: !!parsed.spam,
      language: String(parsed.language || 'en'),
      suggestedAppointment: String(parsed.suggestedAppointment || ''),
    });
  } catch (e) {
    console.error('receptionist route:', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

// Monthly AI allowance: a failed AI call gives its unit back.
export const POST = withAiAllowanceRefund(handlePost);
