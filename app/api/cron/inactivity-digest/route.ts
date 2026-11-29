import { NextRequest } from 'next/server';
import { handleInactivityDigestCron, inactivityDigestMaxDuration } from '@/lib/inactivity-digest-cron';

export const maxDuration = inactivityDigestMaxDuration;
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return handleInactivityDigestCron(request);
}
