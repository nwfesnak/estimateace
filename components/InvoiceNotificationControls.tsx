'use client';

import { Button } from '@/components/ui/button';
import {
  deriveLastInvoiceNotification,
  formatLastInvoiceNotification,
  type InvoiceNotificationEntry,
} from '@/lib/invoice-notification-state';

/**
 * Dashboard Invoices section: Paused badge, "Last notification" line, and the
 * per-invoice Pause / Resume button for automatic client reminders.
 */
export function InvoiceNotificationControls({
  invoice,
  entry,
  busy = false,
  canToggle = true,
  onToggle,
}: {
  invoice: unknown;
  entry: InvoiceNotificationEntry | undefined;
  busy?: boolean;
  canToggle?: boolean;
  onToggle: (nextPaused: boolean) => void;
}) {
  const paused = entry?.paused === true;
  const last = deriveLastInvoiceNotification(invoice, entry);
  const lastText = formatLastInvoiceNotification(last);
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
      data-testid="invoice-notification-controls"
      onClick={(e) => e.stopPropagation()}
    >
      {paused ? (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 font-semibold text-amber-900"
          data-testid="invoice-notifications-paused-badge"
          title="Automatic reminders are paused for this invoice. You can still send it manually."
        >
          <span aria-hidden="true">⏸</span> Paused
        </span>
      ) : null}
      <span
        className="text-gray-600"
        data-testid="invoice-last-notification"
        title="Latest email or text sent to the client about this invoice (your local time)"
      >
        {lastText}
      </span>
      {canToggle ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          className={`h-7 px-2 text-xs ${
            paused
              ? 'border-emerald-500 text-emerald-700 hover:bg-emerald-50'
              : 'border-amber-500 text-amber-800 hover:bg-amber-50'
          }`}
          data-testid={paused ? 'invoice-resume-notifications' : 'invoice-pause-notifications'}
          aria-pressed={paused}
          title={
            paused
              ? 'Resume automatic reminders for this invoice'
              : 'Pause automatic reminders for this invoice (manual Send still works)'
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggle(!paused);
          }}
        >
          {busy ? 'Saving…' : paused ? 'Resume notifications' : 'Pause notifications'}
        </Button>
      ) : null}
    </div>
  );
}
