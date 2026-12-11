import { NextRequest } from 'next/server';
import { handleLifecycleTestSend } from '@/lib/lifecycle-test-send';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/** Guarded test-send: sample emails to the owner address only. See lib/lifecycle-test-send.ts. */
export async function POST(request: NextRequest) {
  return handleLifecycleTestSend(request);
}
