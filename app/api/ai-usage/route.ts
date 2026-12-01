import { NextRequest, NextResponse } from 'next/server';
import { getUserFromRequest } from '@/lib/supabase/auth-user';
import { requireWorkspaceOwner } from '@/lib/workspace';
import { loadAiUsageSummary } from '@/lib/ai-allowance-store';
import { AI_PACK_ORDER, AI_PACKS, packPriceId } from '@/lib/ai-allowance';
import { loadReceptionistBilling, receptionistAddonHasAccess } from '@/lib/receptionist-billing';
import { currentUsagePeriod, loadReceptionistUsage } from '@/lib/receptionist-usage';
import { includedAiMinutesForPeriod, monthlyAiMinutesCap } from '@/lib/receptionist-caps';

export const dynamic = 'force-dynamic';

/**
 * GET /api/ai-usage — this period's AI allowance usage for the workspace (crew see their
 * owner's). Feeds the Profile → Billing meter, the 80% warning and the limit screen.
 */
export async function GET(request: NextRequest) {
  try {
    const { user, error: authError } = await getUserFromRequest(request);
    if (!user) return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    const ws = await requireWorkspaceOwner(user.id);
    if (ws.denied) return ws.denied;
    const ownerId = ws.ownerUserId;

    const summary = await loadAiUsageSummary(ownerId);

    let receptionist: { active: boolean; minutesUsed: number; minutesCap: number; minutesIncluded: number; periodEnd: string } | null = null;
    try {
      const billing = await loadReceptionistBilling(ownerId);
      if (receptionistAddonHasAccess(billing)) {
        const period = await currentUsagePeriod(ownerId);
        const usage = await loadReceptionistUsage(ownerId, period);
        receptionist = {
          active: true,
          minutesUsed: Math.ceil(Math.max(0, usage?.monthAiSeconds || 0) / 60),
          minutesCap: usage ? monthlyAiMinutesCap(usage) : includedAiMinutesForPeriod(period.periodStart),
          minutesIncluded: includedAiMinutesForPeriod(period.periodStart),
          periodEnd: period.periodEnd,
        };
      }
    } catch {
      receptionist = null;
    }

    return NextResponse.json(
      {
        ok: true,
        available: summary.available,
        enforced: summary.enforced,
        periodStart: summary.period.periodStart,
        periodEnd: summary.period.periodEnd,
        basis: summary.period.basis,
        tier: summary.period.tier || 'paid',
        trialEndsAt: summary.period.trialEndsAt || null,
        trialRampEndsAt: summary.period.trialRampEndsAt || null,
        wallet: summary.wallet,
        receptionist,
        isCrew: ws.isCrew,
        packs: AI_PACK_ORDER.map((k) => {
          const p = AI_PACKS[k];
          return {
            key: p.key,
            short: p.short,
            priceDisplay: p.priceDisplay,
            credits: p.credits,
            requiresReceptionistAddon: Boolean(p.requiresReceptionistAddon),
            // false until the Stripe price is configured (proposed credit packs) → "Coming soon"
            purchasable: Boolean(packPriceId(k)),
          };
        }),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
