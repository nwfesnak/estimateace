import { notFound } from 'next/navigation';
import { ArchiveEstimatesPreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for the "Active | Archived" toggle on the Estimates and Invoices lists
 * (mock data only, nothing saved). Not served in production. /preview/archive-estimates
 */
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <ArchiveEstimatesPreview />;
}
