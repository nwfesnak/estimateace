'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ExtraLeadForwardEmails } from '@/components/ExtraLeadForwardEmails';

/** Mock Profile section: lead email summaries + extra lead emails. example.com addresses only. */
export function ExtraLeadEmailsPreview() {
  return (
    <main className="min-h-screen bg-white p-4 sm:p-8">
      <div className="mx-auto max-w-2xl space-y-4">
        <h1 className="text-xl font-bold text-slate-900">Profile (mock preview)</h1>
        <div className="border rounded-xl p-4 space-y-4 bg-gray-50">
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-semibold mb-2">Your business inbox (any provider)</label>
              <Input type="email" value="leads@example.com" readOnly className="bg-white max-w-md" />
              <p className="text-xs text-gray-500 mt-2 leading-relaxed">
                Works with <strong>any</strong> email — Gmail, Outlook, Yahoo, Apple, Zoho, custom domain, etc.
              </p>
            </div>

            <div className="rounded-xl border border-sky-200 bg-white p-3 space-y-2">
              <p className="text-sm font-semibold text-slate-800">Forward leads to this EstimateAce address</p>
              <p className="text-xs text-gray-500 leading-relaxed">
                In your email settings, set up <strong>auto-forward</strong> (or forward individual lead emails) to
                the address below. We summarize them onto <strong>Dashboard → Email summaries</strong>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-xs sm:text-sm bg-slate-100 border rounded-lg px-2 py-1.5 break-all text-slate-800">
                  u0123abcd@leads.example.com
                </code>
                <Button type="button" size="sm" variant="outline">
                  Copy
                </Button>
              </div>
            </div>

            <ExtraLeadForwardEmails
              workspaceUserId={null}
              preview={{
                emails: ['office@example.com', 'partner@example.com'],
                primaryEmail: 'owner@example.com',
              }}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
