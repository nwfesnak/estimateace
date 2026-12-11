import { notFound } from 'next/navigation';
import { LiveMaterialPricesPreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Visual harness for live material prices on AI Price Quote (mock data only — no xAI calls,
 * nothing saved). Not served in production. /preview/live-material-prices
 */
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <LiveMaterialPricesPreview />;
}
