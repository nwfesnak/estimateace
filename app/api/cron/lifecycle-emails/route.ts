import { NextRequest } from 'next/server';
import { handleLifecycleEmailsCron } from '@/lib/lifecycle-emails-cron';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return handleLifecycleEmailsCron(request);
}
