import { notFound } from 'next/navigation';
import { AiUsagePreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for the monthly AI allowance UI (mock data only, no API calls).
 * Not served in production. /preview/ai-usage?state=full|partial|warning|empty|limit|native|native-limit|trial|trial-limit
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.VERCEL_ENV === 'production') notFound();
  const sp = await searchParams;
  const state = String(sp.state || 'partial');
  return <AiUsagePreview state={state} />;
}
