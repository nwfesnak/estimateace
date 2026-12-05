'use client';

import * as React from 'react';
import { Check, X } from 'lucide-react';
import type { GuideProgress, GuideStepId } from '@/lib/first-estimate-guide';

const STEPS: Array<{ id: GuideStepId; title: string; detail: string }> = [
  { id: 'client', title: 'Add your client', detail: 'Name plus an email or mobile number.' },
  {
    id: 'items',
    title: 'Add line items',
    detail: 'Describe the work and a price. Clients see the total for each line (you can add qty or sq ft later).',
  },
  { id: 'send', title: 'Send it', detail: 'Your client gets a link to view and approve it by email or text.' },
];

function StepBadge({ n, done, active }: { n: number; done: boolean; active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
        done
          ? 'bg-emerald-600 text-white'
          : active
            ? 'bg-white text-emerald-700 ring-2 ring-emerald-600'
            : 'bg-slate-200 text-slate-600'
      }`}
    >
      {done ? <Check className="h-4 w-4" /> : n}
    </span>
  );
}

/** Dashboard card: start a first estimate (blank or sample job). */
export function FirstEstimateGuideCard({
  onStartSample,
  onStartBlank,
  onDismiss,
  busy,
}: {
  onStartSample: () => void;
  onStartBlank: () => void;
  onDismiss: () => void;
  busy?: boolean;
}) {
  return (
    <section
      data-testid="first-estimate-guide-card"
      aria-labelledby="first-estimate-guide-title"
      className="relative mb-8 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 shadow-sm sm:p-6"
    >
      <button
        type="button"
        onClick={onDismiss}
        className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-emerald-100"
        aria-label="Hide the first estimate guide"
        data-testid="first-estimate-guide-dismiss"
      >
        <X className="h-5 w-5" />
      </button>
      <h3 id="first-estimate-guide-title" className="pr-10 text-xl font-semibold text-[#1e293b]">
        Send your first estimate in about 5 minutes
      </h3>
      <p className="mt-1 pr-10 text-sm text-slate-600">
        Three steps. Start from a sample job you can edit, or start blank.
      </p>
      <ol className="mt-4 space-y-3">
        {STEPS.map((s, i) => (
          <li key={s.id} className="flex items-start gap-3">
            <StepBadge n={i + 1} done={false} active={i === 0} />
            <div className="min-w-0">
              <div className="font-semibold text-slate-800">{s.title}</div>
              <div className="text-sm text-slate-600">{s.detail}</div>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          disabled={busy}
          onClick={onStartSample}
          data-testid="first-estimate-guide-sample"
          className="min-h-11 rounded-lg bg-[#10b981] px-5 py-2.5 font-semibold text-white hover:bg-[#059669] disabled:opacity-60"
        >
          Start with a sample job
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onStartBlank}
          data-testid="first-estimate-guide-blank"
          className="min-h-11 rounded-lg border border-emerald-600 bg-white px-5 py-2.5 font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-60"
        >
          Start a blank estimate
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="min-h-11 rounded-lg px-3 py-2.5 text-sm text-slate-600 underline-offset-2 hover:underline"
        >
          Skip, I&apos;ll explore on my own
        </button>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Tip: send the first one to your own email or phone to see exactly what your client gets.
      </p>
    </section>
  );
}

/** Editor banner: live progress through client → line items → send. */
export function FirstEstimateGuideSteps({
  progress,
  onGoToStep,
  onSend,
  onDismiss,
  isSample,
}: {
  progress: GuideProgress;
  onGoToStep: (step: GuideStepId) => void;
  onSend: () => void;
  onDismiss: () => void;
  isSample?: boolean;
}) {
  const doneFor = (id: GuideStepId) =>
    id === 'client' ? progress.clientDone : id === 'items' ? progress.itemsDone : false;
  const currentIndex = STEPS.findIndex((s) => s.id === progress.current);
  const current = STEPS[currentIndex] || STEPS[0];
  return (
    <section
      data-testid="first-estimate-guide-steps"
      aria-label="First estimate steps"
      className="relative mb-6 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3 sm:p-4"
    >
      <button
        type="button"
        onClick={onDismiss}
        className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-emerald-100"
        aria-label="Hide the first estimate guide"
      >
        <X className="h-5 w-5" />
      </button>
      <div className="pr-10 text-sm font-semibold text-emerald-900">
        Your first estimate: step {currentIndex + 1} of 3
      </div>
      <ol className="mt-2 grid grid-cols-3 gap-1.5 sm:gap-3">
        {STEPS.map((s, i) => {
          const done = doneFor(s.id);
          const active = s.id === progress.current;
          return (
            <li key={s.id} className="min-w-0">
              <button
                type="button"
                onClick={() => (s.id === 'send' ? onSend() : onGoToStep(s.id))}
                aria-current={active ? 'step' : undefined}
                data-testid={`first-estimate-guide-step-${s.id}`}
                className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold sm:text-sm ${
                  active ? 'bg-white shadow-sm ring-1 ring-emerald-300' : 'hover:bg-white/60'
                } ${done ? 'text-emerald-800' : 'text-slate-700'}`}
              >
                <StepBadge n={i + 1} done={done} active={active} />
                <span className="min-w-0 leading-tight">{s.title}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-slate-700" data-testid="first-estimate-guide-hint">
          {current.detail}
          {isSample && progress.current !== 'client'
            ? ' The sample prices are placeholders: change them to your real prices.'
            : ''}
        </p>
        {progress.current === 'send' ? (
          <button
            type="button"
            onClick={onSend}
            data-testid="first-estimate-guide-send"
            className="min-h-11 shrink-0 rounded-lg bg-[#8b5cf6] px-5 py-2 font-semibold text-white hover:bg-[#7c3aed]"
          >
            Review &amp; send
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onGoToStep(progress.current)}
            className="min-h-11 shrink-0 rounded-lg border border-emerald-600 bg-white px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50"
          >
            {progress.current === 'client' ? 'Go to client' : 'Go to line items'}
          </button>
        )}
      </div>
    </section>
  );
}

/** Send preview tip: the last step. */
export function FirstEstimateGuideSendTip({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      data-testid="first-estimate-guide-send-tip"
      className="relative mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 pr-12 text-sm text-emerald-900"
    >
      <button
        type="button"
        onClick={onDismiss}
        className="absolute right-0.5 top-0.5 flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-emerald-100"
        aria-label="Hide the first estimate guide"
      >
        <X className="h-4 w-4" />
      </button>
      <strong>Step 3 of 3:</strong> this is what your client will see. Tap{' '}
      <strong>Continue to recipients &amp; send</strong>, pick their email or phone, and send. Your
      client can view and approve it from the link, and you can turn it into an invoice later.
    </div>
  );
}
