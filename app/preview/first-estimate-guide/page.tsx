import { notFound } from 'next/navigation';
import { FirstEstimateGuidePreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for the "Send your first estimate" guide (mock data only, no API calls,
 * nothing saved or sent). Not served in production.
 * /preview/first-estimate-guide?start=dashboard|sample|blank
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.VERCEL_ENV === 'production') notFound();
  const sp = await searchParams;
  const start = String(sp.start || 'dashboard');
  return <FirstEstimateGuidePreview start={start === 'sample' || start === 'blank' ? start : 'dashboard'} />;
}
