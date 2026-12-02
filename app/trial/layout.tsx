import type { Metadata } from 'next';

// /trial is a client page, so its page metadata lives here (also used for link previews).
export const metadata: Metadata = {
  title: 'Start your free EstimateAce trial | Estimates, invoices and online payments',
  description:
    'EstimateAce helps contractors write estimates and invoices, use AI help, get clients to approve and pay online, and stay organized. Start your free trial.',
  openGraph: {
    title: 'Start your free EstimateAce trial',
    description:
      'Estimates, invoices, AI help and online approval and payment for contractors.',
    type: 'website',
    siteName: 'EstimateAce',
  },
};

export default function TrialLayout({ children }: { children: React.ReactNode }) {
  return children;
}
