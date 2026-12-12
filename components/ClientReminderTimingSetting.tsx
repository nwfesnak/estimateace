'use client';

/**
 * Profile → "When customers get appointment reminders". Saved as profile.clientReminderLead on the
 * company SETTINGS row. Shared by the page and the preview harness.
 */
import {
  CLIENT_REMINDER_LEADS,
  CLIENT_REMINDER_LEAD_LABELS,
  DEFAULT_CLIENT_REMINDER_LEAD,
  resolveReminderLead,
  type ClientReminderLead,
} from '@/lib/client-morning-reminders';

export function ClientReminderTimingSetting({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: ClientReminderLead) => void;
}) {
  const current = resolveReminderLead(value);
  return (
    <div className="border rounded-xl p-4 bg-white" data-testid="client-reminder-timing-setting">
      <p className="font-semibold">⏰ When customers get appointment reminders</p>
      <p className="text-sm text-gray-500 mt-1">
        Customers you notify when you schedule an appointment get a text and email reminder. Choose how long
        before the appointment it is sent. Reminders go out on the hourly run closest to your choice (within
        about 30 minutes) and only once per appointment.
      </p>
      <select
        data-testid="client-reminder-timing-select"
        aria-label="When customers get appointment reminders"
        value={current}
        onChange={(e) => onChange(resolveReminderLead(e.target.value))}
        className="mt-3 w-full max-w-sm rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
      >
        {CLIENT_REMINDER_LEADS.map((lead) => (
          <option key={lead} value={lead}>
            {CLIENT_REMINDER_LEAD_LABELS[lead]}
            {lead === DEFAULT_CLIENT_REMINDER_LEAD ? ' (default)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}
