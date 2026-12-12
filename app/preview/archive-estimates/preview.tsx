'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ArchiveListToggle, ArchivedListPanel } from '@/components/ArchiveListToggle';
import {
  filterArchivedForList,
  type ArchiveListKind,
  type ArchiveListTab,
} from '@/lib/archive-list-filter';

/** Mock rows only. Names, addresses and numbers are fictional. */
const ACTIVE_ESTIMATES = [
  { id: 'EST-0101', invoiceNumber: 'EST-0101', jobName: 'Kitchen drywall repair', date: 'Dec 8, 2026', address: '12 Sample St', city: 'Charlotte', state: 'NC' },
  { id: 'EST-0102', invoiceNumber: 'EST-0102', jobName: 'Deck staining', date: 'Dec 9, 2026', address: '48 Mock Ave', city: 'Matthews', state: 'NC' },
  { id: 'EST-0103', invoiceNumber: 'EST-0103', jobName: 'Bathroom tile replacement', date: 'Dec 10, 2026', address: '7 Demo Rd', city: 'Concord', state: 'NC' },
];
const ACTIVE_INVOICES = [
  { id: 'INV-0201', invoiceNumber: 'INV-0201', documentType: 'invoice', jobName: 'Gutter cleaning', date: 'Dec 7, 2026', address: '21 Example Ln', city: 'Charlotte', state: 'NC' },
  { id: 'INV-0202', invoiceNumber: 'INV-0202', documentType: 'invoice', jobName: 'Fence post repair', date: 'Dec 10, 2026', address: '90 Placeholder Dr', city: 'Huntersville', state: 'NC' },
];
const ARCHIVED = [
  { id: 'EST-0090', invoiceNumber: 'EST-0090', jobName: 'Garage shelving install', date: 'Nov 20, 2026', city: 'Charlotte', state: 'NC', archived_at: '2026-12-01T15:00:00Z' },
  { id: 'EST-0091', jobname: 'Front porch painting', invoicenumber: 'EST-0091', date: 'Nov 25, 2026', city: 'Mint Hill', state: 'NC', archived_at: '2026-12-05T15:00:00Z' },
  { id: 'INV-0180', invoiceNumber: 'INV-0180', documentType: 'invoice', jobName: 'Water heater swap', date: 'Nov 15, 2026', city: 'Charlotte', state: 'NC', archived_at: '2026-12-02T15:00:00Z' },
  { id: 'INV-0181', invoicenumber: 'INV-0181', documenttype: 'invoice', jobname: 'Attic insulation', date: 'Nov 28, 2026', city: 'Pineville', state: 'NC', archived_at: '2026-12-06T15:00:00Z' },
  { id: 'REC-0005', invoiceNumber: 'REC-0005', documentType: 'recurring_plan', jobName: 'Weekly mowing (canceled)', archived_at: '2026-12-03T15:00:00Z' },
];

function ActiveRows({ kind, rows, onArchive }: { kind: ArchiveListKind; rows: any[]; onArchive: (id: string) => void }) {
  return (
    <div className="space-y-4">
      {rows.map((est) => (
        <div key={est.id} className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 border p-4 rounded-lg bg-white min-w-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <input type="checkbox" className="shrink-0" readOnly />
            <div className="min-w-0">
              <div className="font-medium break-words">{est.jobName}</div>
              <div className="text-sm text-gray-500 break-words">
                {est.invoiceNumber} • {est.date}
                {est.address || est.city ? ' • ' + [est.address, est.city, est.state].filter(Boolean).join(', ') : ''}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 sm:gap-3 shrink-0">
            <Button size="sm">Open</Button>
            {kind === 'estimates' && (
              <Button size="sm" variant="outline" className="border-emerald-600 text-emerald-800">✓ Approve</Button>
            )}
            <Button size="sm" variant="outline" onClick={() => onArchive(est.id)}>Archive</Button>
            <Button size="sm" variant="destructive">Delete</Button>
          </div>
        </div>
      ))}
    </div>
  );
}

function ListMock({ kind }: { kind: ArchiveListKind }) {
  const [tab, setTab] = useState<ArchiveListTab>('active');
  const [archived, setArchived] = useState<any[]>(ARCHIVED);
  const [active, setActive] = useState<any[]>(kind === 'invoices' ? ACTIVE_INVOICES : ACTIVE_ESTIMATES);
  const [note, setNote] = useState('');
  const archivedRows = filterArchivedForList(archived, kind);
  const noun = kind === 'invoices' ? 'Open Invoices' : 'All Estimates';

  return (
    <section className="w-full max-w-full min-w-0" data-testid={'preview-' + kind}>
      <Button variant="outline" className="mb-6">← Back to Dashboard</Button>
      <ArchiveListToggle kind={kind} tab={tab} archivedCount={archivedRows.length} onChange={setTab} />
      {note && <p className="mb-3 text-sm text-emerald-700" data-testid="preview-note">{note}</p>}
      {tab === 'archived' && (
        <ArchivedListPanel
          kind={kind}
          rows={archivedRows}
          canUnarchive
          onOpen={(row) => setNote('Open ' + row.id + ' (mock)')}
          onUnarchive={(row) => {
            setArchived((prev) => prev.filter((r) => r.id !== row.id));
            setActive((prev) => [...prev, row]);
            setNote('✅ ' + row.id + ' unarchived (mock, nothing saved)');
            setTab('active');
          }}
        />
      )}
      {tab === 'active' && (
        <>
          <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4">
            <h2 className="text-2xl sm:text-3xl font-semibold">{noun}</h2>
          </div>
          <ActiveRows
            kind={kind}
            rows={active}
            onArchive={(id) => {
              const row = active.find((r) => r.id === id);
              if (!row) return;
              setActive((prev) => prev.filter((r) => r.id !== id));
              setArchived((prev) => [...prev, { ...row, archived_at: new Date().toISOString() }]);
              setNote('✅ ' + id + ' archived (mock, nothing saved)');
            }}
          />
        </>
      )}
    </section>
  );
}

export function ArchiveEstimatesPreview() {
  return (
    <main className="mx-auto max-w-5xl p-4 sm:p-6 space-y-12">
      <p className="text-xs text-gray-400">Preview with mock data only. Nothing is saved.</p>
      <ListMock kind="estimates" />
      <hr />
      <ListMock kind="invoices" />
    </main>
  );
}
