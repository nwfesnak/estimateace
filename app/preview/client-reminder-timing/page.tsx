import { notFound } from 'next/navigation';
import { ClientReminderTimingPreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for the customer appointment reminder timing setting (mock data only: no sends,
 * nothing saved). Not served in production. /preview/client-reminder-timing?lead=morning|1h|2h|1d|2d
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.VERCEL_ENV === 'production') notFound();
  const sp = await searchParams;
  return <ClientReminderTimingPreview initialLead={String(sp.lead || '')} />;
}
