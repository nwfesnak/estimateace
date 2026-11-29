import { NextRequest } from 'next/server';
import { handleInactivityDigestCron } from '@/lib/inactivity-digest-cron';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return handleInactivityDigestCron(request);
}
