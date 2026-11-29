import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { runInactivityDigest } from '@/lib/inactivity-digest-runner';
import { buildInactivityDigestDeps } from '@/lib/inactivity-digest-deps';

export const inactivityDigestMaxDuration = 60;

function authorized(request: NextRequest, secret: string): boolean {
  const got = Buffer.from(String(request.headers.get('authorization') || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Daily: email operators about accounts that newly crossed 30 days inactive.
 * Never deletes data. Vercel Cron sends Authorization: Bearer $CRON_SECRET.
 * `?dryRun=1` plans without sending or writing.
 */
export async function handleInactivityDigestCron(request: NextRequest): Promise<NextResponse> {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured.' }, { status: 503 });
  }
  if (!authorized(request, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const admin = getSupabaseAdmin();
  if (!admin) return NextResponse.json({ error: 'No admin client' }, { status: 500 });

  const forceDry = ['1', 'true', 'yes'].includes(
    String(request.nextUrl.searchParams.get('dryRun') || '').toLowerCase()
  );

  try {
    const report = await runInactivityDigest(buildInactivityDigestDeps(admin), { dryRun: forceDry });
    if (report.errors.length) console.error('cron/inactivity-digest errors:', report.errors);
    console.info(
      'cron/inactivity-digest:',
      JSON.stringify({
        dryRun: report.dryRun,
        candidates: report.candidates,
        newAccounts: report.newAccounts,
        sent: report.sent,
      })
    );
    return NextResponse.json({ ok: report.errors.length === 0, ...report });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('cron/inactivity-digest:', msg);
    const missing = /inactivity_digest|does not exist|schema cache/i.test(msg);
    return NextResponse.json(
      { ok: false, error: missing ? 'Run supabase/inactivity-digest-2026-11.sql first.' : 'Run failed' },
      { status: missing ? 503 : 500 }
    );
  }
}
