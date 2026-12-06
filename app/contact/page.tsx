'use client';

import { useEffect } from 'react';
import { CompanyMailingAddress } from '@/components/CompanyMailingAddress';

/**
 * Public Contact Us URL used in the 6-month welcome email.
 * The message form lives on Profile → Billing / Contact Us in the main app,
 * so this route deep-links there (?profile=billing) after a 200 response.
 */
export default function ContactPage() {
  useEffect(() => {
    window.location.replace('/?profile=billing');
  }, []);

  return (
    <main className="min-h-screen bg-[#f8fafc] text-[#0f172a] flex items-center justify-center px-6">
      <div className="max-w-md text-center">
        <div className="text-2xl font-extrabold text-[#059669] mb-4">EstimateAce</div>
        <h1 className="text-xl font-semibold mb-2">Contact Us</h1>
        <p className="text-slate-600 mb-4">
          Opening Profile → Billing / Contact Us. Log in if you are asked, then send your
          question there.
        </p>
        <div className="text-slate-600 text-sm mb-6">
          <p className="mb-1">You can also email admin@estimateace.com, or write to:</p>
          <CompanyMailingAddress className="not-italic text-slate-700" />
        </div>
        <a
          href="/?profile=billing"
          className="inline-block bg-[#059669] hover:bg-[#047857] text-white font-semibold px-5 py-3 rounded-xl"
        >
          Continue to Contact Us
        </a>
      </div>
    </main>
  );
}
