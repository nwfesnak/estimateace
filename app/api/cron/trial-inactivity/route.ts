import { NextRequest } from 'next/server';
import { handleInactivityDigestCron, inactivityDigestMaxDuration } from '@/lib/inactivity-digest-cron';

export const maxDuration = inactivityDigestMaxDuration;
export const dynamic = 'force-dynamic';

/**
 * Legacy path kept so the existing Vercel cron (`/api/cron/trial-inactivity`,
 * 15:00 UTC daily) cannot delete anyone after this deploy. The job is now the
 * 30-day inactivity admin digest only: no user emails, no exports, no
 * deletions. Prefer /api/cron/inactivity-digest for new schedules.
 */
export async function GET(request: NextRequest) {
  return handleInactivityDigestCron(request);
}
