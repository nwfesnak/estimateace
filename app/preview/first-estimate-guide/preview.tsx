'use client';

import * as React from 'react';
import {
  FirstEstimateGuideCard,
  FirstEstimateGuideSendTip,
  FirstEstimateGuideSteps,
} from '@/components/FirstEstimateGuide';
import { guideProgress, sampleJobLineItems, type GuideStepId } from '@/lib/first-estimate-guide';

type Line = { id: number; description: string; qty: number; unit: string; price: number; total: number };
const blankLine = (): Line => ({ id: 1, description: '', qty: 1, unit: '', price: 0, total: 0 });

/** Mock of the dashboard → editor → send preview path with the real guide components. */
export function FirstEstimateGuidePreview({ start }: { start: 'dashboard' | 'sample' | 'blank' }) {
  const [view, setView] = React.useState<'dashboard' | 'editor' | 'sendPreview'>(
    start === 'dashboard' ? 'dashboard' : 'editor'
  );
  const [hidden, setHidden] = React.useState(false);
  const [isSample, setIsSample] = React.useState(start === 'sample');
  const [client, setClient] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [items, setItems] = React.useState<Line[]>(start === 'sample' ? sampleJobLineItems(1) : [blankLine()]);
  const progress = guideProgress({ clientName: client, emails: [email], phones: [phone], items });
  const total = items.reduce((n, it) => n + (Number(it.total) || 0), 0);

  const begin = (sample: boolean) => {
    setIsSample(sample);
    setItems(sample ? sampleJobLineItems(1) : [blankLine()]);
    setView('editor');
  };
  const goTo = (step: GuideStepId) =>
    document
      .getElementById(step === 'client' ? 'first-guide-client' : 'first-guide-items')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const setLine = (i: number, patch: Partial<Line>) =>
    setItems((prev) =>
      prev.map((it, idx) => {
        if (idx !== i) return it;
        const next = { ...it, ...patch };
        next.total = (Number(next.qty) || 0) * (Number(next.price) || 0);
        return next;
      })
    );

  return (
    <div className="min-h-screen bg-slate-50 px-4 pt-4 pb-16 md:px-8 md:pt-8">
      <div className="mb-4 rounded-md bg-amber-100 px-3 py-1 text-xs text-amber-900">
        Preview harness with mock data. Nothing is saved or sent.
      </div>
      {view === 'dashboard' && (
        <div>
          <h2 className="mb-6 text-4xl font-semibold text-[#1e293b]">Rivera Painting</h2>
          {!hidden ? (
            <FirstEstimateGuideCard
              onStartSample={() => begin(true)}
              onStartBlank={() => begin(false)}
              onDismiss={() => setHidden(true)}
            />
          ) : (
            <p className="text-sm text-slate-500" data-testid="guide-hidden">
              Guide hidden (saved as dismissed; it won&apos;t come back).
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 opacity-60">
            {['New Estimate', 'Estimates', 'Invoices', 'Calendar'].map((t) => (
              <div key={t} className="rounded-xl border bg-white p-4 text-center font-semibold">{t}</div>
            ))}
          </div>
        </div>
      )}
      {view === 'editor' && (
        <div className="w-full max-w-full min-w-0">
          <button type="button" className="mb-4 rounded-md border bg-white px-3 py-2 text-sm" onClick={() => setView('dashboard')}>
            ← Back to Dashboard
          </button>
          {!hidden && (
            <FirstEstimateGuideSteps
              progress={progress}
              isSample={isSample}
              onGoToStep={goTo}
              onSend={() => setView('sendPreview')}
              onDismiss={() => setHidden(true)}
            />
          )}
          <div className="mb-6 flex items-start justify-between">
            <h1 className="text-3xl font-bold text-[#1e293b]">Rivera Painting</h1>
            <div className="text-right">
              <div className="text-sm text-gray-500">Document #</div>
              <div className="font-mono text-2xl font-bold text-[#10b981]">EST-0001</div>
            </div>
          </div>
          <div id="first-guide-client" className="mb-6 grid grid-cols-1 gap-4 rounded-xl border bg-white p-4 md:grid-cols-2">
            <label className="text-sm font-semibold">
              Client
              <input data-testid="mock-client" className="mt-1 w-full rounded-md border px-3 py-2 font-normal" placeholder="Client" value={client} onChange={(e) => setClient(e.target.value)} />
            </label>
            <label className="text-sm font-semibold">
              Address
              <input className="mt-1 w-full rounded-md border px-3 py-2 font-normal" placeholder="Street address" />
            </label>
            <label className="text-sm font-semibold">
              Client email
              <input data-testid="mock-email" className="mt-1 w-full rounded-md border px-3 py-2 font-normal" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label className="text-sm font-semibold">
              Client phone
              <input data-testid="mock-phone" className="mt-1 w-full rounded-md border px-3 py-2 font-normal" placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
          </div>
          <div id="first-guide-items" className="mb-6 space-y-3 rounded-xl border bg-white p-3">
            {items.map((it, i) => (
              <div key={it.id} className="overflow-hidden rounded-xl border">
                <div className="bg-[#1e293b] px-3 py-2 text-sm font-semibold text-white">Line {i + 1}</div>
                <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1fr_140px]">
                  <textarea data-testid={`mock-desc-${i}`} className="min-h-16 rounded-md border px-3 py-2 text-sm" placeholder="Description" value={it.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                  <label className="text-xs font-semibold text-slate-600">
                    Total
                    <input data-testid={`mock-price-${i}`} inputMode="decimal" className="mt-1 w-full rounded-md border px-3 py-2 text-base" value={it.price ? String(it.price) : ''} placeholder="0.00" onChange={(e) => setLine(i, { price: parseFloat(e.target.value) || 0 })} />
                  </label>
                </div>
              </div>
            ))}
            <div className="text-right text-lg font-bold">Total ${total.toFixed(2)}</div>
          </div>
        </div>
      )}
      {view === 'sendPreview' && (
        <div className="mx-auto max-w-4xl">
          <button type="button" className="mb-4 rounded-md border bg-white px-3 py-2 text-sm" onClick={() => setView('editor')}>
            ← Back to editor
          </button>
          <h2 className="mb-4 text-3xl font-semibold">Send Estimate Preview</h2>
          {!hidden && <FirstEstimateGuideSendTip onDismiss={() => setHidden(true)} />}
          <div className="rounded-xl border bg-white p-4">
            <div className="mb-2 font-semibold">{client || 'Client'}</div>
            {items.map((it) => (
              <div key={it.id} className="flex justify-between gap-3 border-b py-2 text-sm">
                <span className="min-w-0">{it.description}</span>
                <span className="shrink-0 font-semibold">${it.total.toFixed(2)}</span>
              </div>
            ))}
            <div className="mt-2 text-right font-bold">Total ${total.toFixed(2)}</div>
          </div>
          <button type="button" className="mt-4 rounded-md bg-[#f97316] px-8 py-3 text-lg text-white">
            📧 Continue to recipients &amp; send
          </button>
        </div>
      )}
    </div>
  );
}
