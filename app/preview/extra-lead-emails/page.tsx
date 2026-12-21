import { notFound } from 'next/navigation';
import { ExtraLeadEmailsPreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for Profile → extra lead email addresses (mock data only — no Supabase,
 * no emails sent). Not served in production. /preview/extra-lead-emails
 */
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <ExtraLeadEmailsPreview />;
}
