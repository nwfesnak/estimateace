'use client';

import { Button } from '@/components/ui/button';
import type { ArchiveListKind, ArchiveListTab } from '@/lib/archive-list-filter';

type ToggleProps = {
  kind: ArchiveListKind;
  tab: ArchiveListTab;
  onChange: (tab: ArchiveListTab) => void;
  archivedCount: number;
};

/** "Active | Archived" switch shown at the top of the Estimates and Invoices lists. */
export function ArchiveListToggle({ kind, tab, onChange, archivedCount }: ToggleProps) {
  const base = 'px-4 py-1.5 text-sm rounded-md font-medium transition-colors';
  return (
    <div
      role="tablist"
      aria-label={kind === 'invoices' ? 'Invoice list filter' : 'Estimate list filter'}
      data-testid={kind + '-archive-toggle'}
      className="inline-flex gap-1 rounded-lg border bg-gray-50 p-1 mb-4"
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'active'}
        data-testid={kind + '-tab-active'}
        onClick={() => onChange('active')}
        className={base + ' ' + (tab === 'active' ? 'bg-white shadow text-gray-900' : 'text-gray-600 hover:text-gray-900')}
      >
        Active
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'archived'}
        data-testid={kind + '-tab-archived'}
        onClick={() => onChange('archived')}
        className={base + ' ' + (tab === 'archived' ? 'bg-white shadow text-gray-900' : 'text-gray-600 hover:text-gray-900')}
      >
        Archived{archivedCount > 0 ? ' (' + archivedCount + ')' : ''}
      </button>
    </div>
  );
}

type ListProps = {
  kind: ArchiveListKind;
  rows: any[];
  canUnarchive: boolean;
  onOpen: (row: any) => void;
  onUnarchive: (row: any) => void;
};

/**
 * Archived rows of one kind (from archive-est) with Open and Unarchive only.
 * No Delete here; the Company Profile archives view keeps its own actions.
 */
export function ArchivedListPanel({ kind, rows, canUnarchive, onOpen, onUnarchive }: ListProps) {
  const noun = kind === 'invoices' ? 'invoices' : 'estimates';
  return (
    <div className="space-y-4" data-testid={kind + '-archived-list'}>
      <p className="text-sm text-gray-500">
        Archived {noun} are hidden from your active list. Unarchive one to move it back. Nothing here is deleted.
      </p>
      {rows.length === 0 && (
        <div className="border border-dashed rounded-lg p-8 text-center text-sm text-gray-500 bg-white">
          No archived {noun}.
        </div>
      )}
      {rows.map((row) => {
        const num = row.invoiceNumber ?? row.invoicenumber ?? row.id;
        const archivedAt = row.archived_at ? new Date(row.archived_at) : null;
        const place = [row.address, row.city, row.state].filter(Boolean).join(', ');
        return (
          <div
            key={row.id}
            data-testid="archived-row"
            className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 border p-4 rounded-lg bg-white min-w-0"
          >
            <div className="min-w-0">
              <div className="font-medium break-words">{row.jobName ?? row.jobname ?? 'Untitled'}</div>
              <div className="text-sm text-gray-500 break-words">
                {num}
                {row.date ? ' • ' + row.date : ''}
                {place ? ' • ' + place : ''}
                {archivedAt && !Number.isNaN(archivedAt.getTime())
                  ? ' • Archived: ' + archivedAt.toLocaleDateString()
                  : ''}
              </div>
            </div>
            <div className="flex flex-wrap gap-2 sm:gap-3 shrink-0">
              <Button size="sm" variant="outline" onClick={() => onOpen(row)}>
                Open
              </Button>
              {canUnarchive && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-[#10b981] text-[#10b981] hover:bg-emerald-50"
                  data-testid="unarchive-button"
                  onClick={() => onUnarchive(row)}
                >
                  Unarchive
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
