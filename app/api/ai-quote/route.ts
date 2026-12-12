import { requireWorkspaceOwner } from '@/lib/workspace';
/**
 * Template-first AI quote API.
 * AI classifies + extracts facts only. Fixed templates set price.
 * materials + labor === line total always (reconciled).
 */
import { NextRequest, NextResponse } from 'next/server';
import { TWO_STEP_REQUIRED, twoStepPending } from '@/lib/supabase/auth-user';
import { createClient } from '@supabase/supabase-js';
import {
  resolveRegionalPricing,
  type QuoteLineContext,
  type QuoteLocationInput,
} from '@/lib/ai-quote-region';
import { analyzeJobImage } from '@/lib/analyze-job-image';
import { getXaiApiKey } from '@/lib/xai-config';
import {
  normalizeAiPriceMemory,
  type AiPriceMemory,
} from '@/lib/ai-price-memory';
import { extractQuoteScope } from '@/lib/quote-extractor';
import {
  factQuestionsFor,
  priceTemplate,
  type QuoteFacts,
} from '@/lib/quote-templates';
import { enforceAppAccess, workspaceOwnerId } from '@/lib/billing-access';
import {
  refundAiAllowanceFeature,
  reserveAiAllowance,
  withAiAllowanceRefund,
} from '@/lib/ai-allowance-store';
import { reserveAiQuota } from '@/lib/rate-limit';
import { LIVE_QUOTE_CREDITS } from '@/lib/ai-allowance';
import { LIVE_QUOTE_LIMITS } from '@/lib/live-materials-shared';
import { maybeRunLiveMaterialsQuote, type LiveQuoteOutcome } from '@/lib/live-material-prices';
import { loadLiveMaterialPricesEnabled } from '@/lib/live-material-setting';

export const maxDuration = 60;
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const rateLimitMap = new Map<string, { count: number; resetTime: number }>();
const RATE_LIMIT = 10;
const WINDOW_MS = 60 * 1000;
/** Live material searches per user per minute (in addition to the 10/min quote limit). */
const liveRateLimitMap = new Map<string, { count: number; resetTime: number }>();

function allowLivePerMinute(userId: string): boolean {
  const now = Date.now();
  const entry = liveRateLimitMap.get(userId);
  if (!entry || now > entry.resetTime) {
    liveRateLimitMap.set(userId, { count: 1, resetTime: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= LIVE_QUOTE_LIMITS.perMinute) return false;
  entry.count += 1;
  return true;
}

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
  if (error || !user) {
    return { user: null, error: 'Unauthorized' };
  }

  if (twoStepPending(request, user)) return { user: null, error: TWO_STEP_REQUIRED };
  return { user, error: null };
}

function checkRateLimit(userId: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(userId);

  if (!entry || now > entry.resetTime) {
    rateLimitMap.set(userId, { count: 1, resetTime: now + WINDOW_MS });
    return { allowed: true };
  }

  if (entry.count >= RATE_LIMIT) {
    return { allowed: false, retryAfter: Math.ceil((entry.resetTime - now) / 1000) };
  }

  entry.count += 1;
  return { allowed: true };
}

function parseFactsBody(raw: any): QuoteFacts {
  if (!raw || typeof raw !== 'object') return {};
  const out: QuoteFacts = {};
  for (const key of [
    'floorSqft',
    'wallSqft',
    'roofSqft',
    'areaSqft',
    'linearFeet',
    'coats',
    'ceilingFt',
    'quantity',
  ] as const) {
    const n = Number(raw[key]);
    if (Number.isFinite(n) && n > 0) out[key] = n;
  }
  if (raw.notes) out.notes = String(raw.notes);
  return out;
}

async function handlePost(request: NextRequest) {
  try {
    const { user, error: authError } = await verifyUser(request);
    if (!user) {
      return NextResponse.json({ error: authError || 'Unauthorized' }, { status: 401 });
    }
    const paywall = await enforceAppAccess(user.id);
    if (paywall) return paywall;
    const ws = await requireWorkspaceOwner(user.id, undefined, {
      requirePricing: true,
      requireTab: ['estimates', 'invoices', 'newEstimate'],
    });
    if (ws.denied) return ws.denied;

    const rateCheck = checkRateLimit(user.id);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: `Rate limit exceeded. Try again in ${rateCheck.retryAfter} seconds.` },
        { status: 429, headers: { 'Retry-After': String(rateCheck.retryAfter) } }
      );
    }

    {
      const quota = await reserveAiQuota(await workspaceOwnerId(user.id), 'ai');
      if (quota) return quota;
    }

    // Extractor may run without Grok (deterministic). Pricing never needs Grok.
    // Photo analysis still needs the key.
    const body = await request.json().catch(() => ({}));
    let jobDescription = String(body?.description || '').trim();
    const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const imageUrl = typeof body?.imageUrl === 'string' ? body.imageUrl : undefined;
    {
      // EA credits: a quote with a job photo is "photo analysis" (5), text only is 2.
      const over = await reserveAiAllowance(
        request,
        await workspaceOwnerId(user.id),
        imageBase64 || imageUrl ? 'photo_analyze' : 'text_quote'
      );
      if (over) return over;
    }
    let imageAnalysis: Awaited<ReturnType<typeof analyzeJobImage>> | null = null;

    if (imageBase64 || imageUrl) {
      if (!getXaiApiKey()) {
        return NextResponse.json(
          {
            error:
              'GROK_API_KEY is missing for photo analysis. Add it in Vercel env, or type a text description instead.',
          },
          { status: 500 }
        );
      }
      try {
        imageAnalysis = await analyzeJobImage({
          imageBase64,
          imageUrl,
          hint: jobDescription,
        });
        jobDescription = imageAnalysis.scopeDescription;
      } catch (err: any) {
        console.error('ai-quote photo analysis:', err?.message || err);
        return NextResponse.json(
          { error: 'Could not analyze the photo. Try another photo or type a description.' },
          { status: 400 }
        );
      }
    }

    if (jobDescription.length < 3) {
      return NextResponse.json(
        {
          error:
            imageBase64 || imageUrl
              ? 'Could not extract enough scope from the photo. Add a short text note and try again.'
              : 'Description must be at least 3 characters, or upload a job photo.',
        },
        { status: 400 }
      );
    }

    const jobLocation = (body?.jobLocation || body?.location) as QuoteLocationInput | undefined;
    const companyLocation = body?.companyLocation as QuoteLocationInput | undefined;
    const lineContext = body?.lineContext as QuoteLineContext | undefined;
    const priceMemory: AiPriceMemory = normalizeAiPriceMemory(body?.priceMemory);
    const preferredLaborRate = priceMemory.laborRate;
    const regional = resolveRegionalPricing(jobLocation, companyLocation);

    const factsOverride = parseFactsBody(body?.facts);
    // Line qty can seed wall/area when user already set SF on the line
    const lineQty = Number(lineContext?.qty);
    if (Number.isFinite(lineQty) && lineQty >= 20) {
      const unit = String(lineContext?.unit || '').toLowerCase();
      if (/sf|sqft|sq\.?\s*ft|square/.test(unit)) {
        if (!factsOverride.floorSqft && lineQty >= 400) factsOverride.floorSqft = lineQty;
        if (!factsOverride.wallSqft && lineQty < 400) factsOverride.wallSqft = lineQty;
        if (!factsOverride.areaSqft) factsOverride.areaSqft = lineQty;
        if (!factsOverride.roofSqft && lineQty >= 200) factsOverride.roofSqft = lineQty;
      }
      if (/lf|lin|ft|feet/i.test(unit) && !factsOverride.linearFeet) {
        factsOverride.linearFeet = lineQty;
      }
    }

    const templateIdOverride = body?.templateId
      ? String(body.templateId).trim()
      : undefined;

    const extracted = await extractQuoteScope({
      description: jobDescription,
      factsOverride,
      templateIdOverride,
      skipLlm: body?.skipLlm === true,
    });

    if (extracted.missingFacts.length > 0) {
      return NextResponse.json({
        needsFacts: true,
        templateId: extracted.templateId,
        templateLabel: extracted.templateLabel,
        missingFacts: extracted.missingFacts,
        questions: factQuestionsFor(extracted.templateId, extracted.missingFacts),
        partialFacts: extracted.facts,
        scopeSummary: extracted.scopeSummary,
        confidence: extracted.confidence,
        pricingMethod: 'template-v1',
        analyzedScope: imageAnalysis?.scopeDescription || undefined,
        imageAnalysis: imageAnalysis || undefined,
        pricingRegion: {
          label: regional.label,
          state: regional.state,
          materialMultiplier: regional.materialMultiplier,
          laborMultiplier: regional.laborMultiplier,
          costTier: regional.costTier,
        },
        message: `Need a few details to price “${extracted.templateLabel}” accurately.`,
      });
    }

    const quote = priceTemplate(
      extracted.templateId,
      extracted.facts,
      regional,
      jobDescription,
      preferredLaborRate
    );

    // Live material prices (AI Price Quote button; not photo quotes). The built-in quote
    // above is the fallback. Labor always stays built-in.
    // Server-enforced: live mode only when the account's Profile setting is ON.
    // OFF (default) = today's built-in quote, text_quote, 2 credits.
    const live: LiveQuoteOutcome | null = await maybeRunLiveMaterialsQuote({
      requested: body?.liveMaterials === true,
      hasPhoto: Boolean(imageBase64 || imageUrl),
      resolveOwnerId: () => workspaceOwnerId(user.id),
      settingEnabled: (ownerId) => loadLiveMaterialPricesEnabled(ownerId),
      quote,
      regional,
      savedLaborRate: Boolean(preferredLaborRate && preferredLaborRate >= 10),
      extraCredits: LIVE_QUOTE_CREDITS.searchExtra,
      deps: (ownerId) => ({
        apiKey: getXaiApiKey(),
        allowPerMinute: () => allowLivePerMinute(user.id),
        // The route already took 1 daily unit for this quote.
        reserveDailyExtra: () => reserveAiQuota(ownerId, 'ai', LIVE_QUOTE_LIMITS.dailyCapCost - 1),
        reserveExtraCredits: () =>
          reserveAiAllowance(request, ownerId, 'live_quote', LIVE_QUOTE_CREDITS.searchExtra),
        refundExtraCredits: () => refundAiAllowanceFeature(request, 'live_quote'),
      }),
    });
    const priced = live?.fields ? { ...quote, ...live.fields } : quote;

    // Identity check — should already hold from reconcileQuote
    const built = Math.round((priced.materialsCostTotal + priced.laborCostTotal) * 100) / 100;
    if (Math.abs(built - priced.total) > 0.05) {
      console.error('template quote identity fail', {
        built,
        total: priced.total,
        templateId: quote.templateId,
      });
    }

    return NextResponse.json({
      unitPrice: priced.unitPrice,
      unit: priced.unit,
      suggestedQty: priced.suggestedQty,
      total: priced.total,
      billingMode: priced.billingMode,
      breakdown: priced.breakdown,
      confidence: priced.confidence,
      materials: priced.materials,
      laborBreakdown: priced.laborBreakdown,
      materialsCostTotal: priced.materialsCostTotal,
      laborCostTotal: priced.laborCostTotal,
      pricingMethod: 'template-v1',
      // Live materials summary (editor only): status, note, labor label, date checked.
      liveMaterials: live?.meta || undefined,
      templateId: quote.templateId,
      templateLabel: extracted.templateLabel,
      factsUsed: quote.factsUsed,
      scopeSummary: extracted.scopeSummary,
      extractSource: extracted.source,
      analyzedScope: imageAnalysis?.scopeDescription || undefined,
      imageAnalysis: imageAnalysis || undefined,
      pricingRegion: {
        label: regional.label,
        state: regional.state,
        materialMultiplier: regional.materialMultiplier,
        laborMultiplier: regional.laborMultiplier,
        costTier: regional.costTier,
      },
      // No competing built-up — total is the only bid
      priceRange: null,
    });
  } catch (e: unknown) {
    console.error('ai-quote template error:', e);
    return NextResponse.json(
      { error: 'Could not price this description' },
      { status: 500 }
    );
  }
}

// Monthly AI allowance: a failed AI call gives its unit back.
export const POST = withAiAllowanceRefund(handlePost);
