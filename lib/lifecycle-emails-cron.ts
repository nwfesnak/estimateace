import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  lifecycleAppUrl,
  lifecycleModeFromEnv,
  lifecycleStartAtFromEnv,
} from '@/lib/lifecycle-emails';
import { runLifecycleEmails } from '@/lib/lifecycle-emails-runner';
import { buildLifecycleEmailsDeps } from '@/lib/lifecycle-emails-deps';

function authorized(request: NextRequest, secret: string): boolean {
  const got = Buffer.from(String(request.headers.get('authorization') || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Daily: day-1 "send your first estimate" nudge + day-3 tip for brand-new accounts.
 *
 * OFF by default: it only sends when LIFECYCLE_EMAILS_MODE is exactly "send". In any other
 * state it is a dry run that returns/logs who would be emailed (masked) and writes nothing.
 * Only accounts created at/after LIFECYCLE_EMAILS_START_AT are eligible (no backfill; with no
 * valid start date nobody is). `?dryRun=1` forces a dry run even in send mode.
 * Vercel Cron sends Authorization: Bearer $CRON_SECRET.
 */
export async function handleLifecycleEmailsCron(request: NextRequest): Promise<NextResponse> {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured.' }, { status: 503 });
  }
  if (!authorized(request, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const forceDry = ['1', 'true', 'yes'].includes(
    String(request.nextUrl.searchParams.get('dryRun') || '').toLowerCase()
  );
  const mode = forceDry ? 'dry-run' : lifecycleModeFromEnv(process.env.LIFECYCLE_EMAILS_MODE);
  const startAt = lifecycleStartAtFromEnv(process.env.LIFECYCLE_EMAILS_START_AT);

  // Nothing to do (and no database access needed) until a start date exists.
  if (!startAt) {
    console.info('cron/lifecycle-emails: LIFECYCLE_EMAILS_START_AT not set; nobody is eligible.');
    return NextResponse.json({ ok: true, mode, startAtConfigured: false, planned: 0, sent: 0 });
  }

  const admin = getSupabaseAdmin();
  if (!admin) return NextResponse.json({ error: 'No admin client' }, { status: 500 });

  try {
    const report = await runLifecycleEmails(buildLifecycleEmailsDeps(admin), {
      mode,
      startAt,
      appUrl: lifecycleAppUrl(),
    });
    if (report.errors.length) console.error('cron/lifecycle-emails errors:', report.errors);
    console.info(
      'cron/lifecycle-emails:',
      JSON.stringify({
        mode: report.mode,
        candidates: report.candidates,
        planned: report.planned,
        sent: report.sent,
        failed: report.failed,
        skipped: report.skipped,
        plan: report.mode === 'dry-run' ? report.plan : undefined,
      })
    );
    return NextResponse.json({ ok: report.errors.length === 0, ...report });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('cron/lifecycle-emails:', msg);
    const missing = /lifecycle_email|does not exist|schema cache|first_document_sent_at/i.test(msg);
    return NextResponse.json(
      { ok: false, error: missing ? 'Run supabase/lifecycle-emails-2026-12.sql first.' : 'Run failed' },
      { status: missing ? 503 : 500 }
    );
  }
}
