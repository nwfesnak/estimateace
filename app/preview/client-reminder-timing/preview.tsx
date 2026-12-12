'use client';

import { useState } from 'react';
import { ClientReminderTimingSetting } from '@/components/ClientReminderTimingSetting';
import { CLIENT_REMINDER_LEADS, CLIENT_REMINDER_LEAD_LABELS, DEFAULT_CLIENT_REMINDER_LEAD, buildClientMorningReminderMessages, resolveReminderLead, type ClientReminderLead } from '@/lib/client-morning-reminders';

const APPT = '2026-12-14T19:00:00.000Z'; // mock: Mon Dec 14, 2:00 PM Eastern
const NOW_BY_LEAD: Record<ClientReminderLead, string> = {
  morning: '2026-12-14T12:05:00.000Z',
  '1h': '2026-12-14T18:00:00.000Z',
  '2h': '2026-12-14T17:00:00.000Z',
  '1d': '2026-12-13T19:00:00.000Z',
  '2d': '2026-12-12T19:00:00.000Z',
};

export function ClientReminderTimingPreview({ initialLead = '' }: { initialLead?: string }) {
  const [lead, setLead] = useState<ClientReminderLead>(resolveReminderLead(initialLead));
  const msg = buildClientMorningReminderMessages({
    appointmentDateTime: APPT,
    timeZone: 'America/New_York',
    companyName: 'Sample Roofing Co.',
    companyPhone: '(704) 555-0100',
    jobName: 'Roof repair',
    now: new Date(NOW_BY_LEAD[resolveReminderLead(lead)]),
  });
  return (
    <main className="mx-auto max-w-2xl space-y-6 bg-white p-6 text-[#1e293b]">
      <section id="profile-setting">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Profile → Appointment reminders (mock)</h2>
        <ClientReminderTimingSetting value={lead} onChange={setLead} />
      </section>
      <section id="choices">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Choices in the dropdown</h2>
        <ul className="list-disc pl-5 text-sm" data-testid="choices">
          {CLIENT_REMINDER_LEADS.map((l) => (
            <li key={l}>
              {CLIENT_REMINDER_LEAD_LABELS[l]}
              {l === DEFAULT_CLIENT_REMINDER_LEAD ? ' (default)' : ''}
            </li>
          ))}
        </ul>
      </section>
      <section id="sample-text">
        <h2 className="mb-2 text-sm font-semibold uppercase text-gray-400">Sample customer text for this choice (mock, nothing sent)</h2>
        <p className="rounded-xl border bg-gray-50 p-3 text-sm" data-testid="sample-sms">{msg.smsText}</p>
      </section>
    </main>
  );
}
