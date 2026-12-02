'use client';

/**
 * Landing sections for /trial (hero, features, showcase, how it works, FAQ, final CTA).
 * The sign-up form itself stays in app/trial/page.tsx. Every call to action scrolls to
 * (and, on desktop, focuses) the form in #signup. Copy lives in lib/trial-landing.ts.
 * No new dependencies and no images: mockups are CSS/SVG.
 */
import * as React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BellRing,
  Check,
  ChevronDown,
  FileText,
  Images,
  CreditCard,
  ScanLine,
  Sparkles,
} from 'lucide-react';
import {
  FEATURES,
  faqItems,
  heroCopy,
  steps,
  type FeatureId,
  type LandingOffer,
} from '@/lib/trial-landing';
import {
  ClientApproveMockup,
  EstimateMockup,
  PhotoViewerMockup,
  RoomScanMockup,
} from '@/components/trial/TrialMockups';

export const SIGNUP_SECTION_ID = 'signup';
export const SIGNUP_FIRST_FIELD_ID = 'trial-company';

function goToSignup(e: React.MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById(SIGNUP_SECTION_ID);
  if (!target) return; // the href="#signup" fallback still works
  e.preventDefault();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  // Do not pop the on-screen keyboard on phones: just bring the form into view.
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (!touch) {
    window.setTimeout(
      () => document.getElementById(SIGNUP_FIRST_FIELD_ID)?.focus({ preventScroll: true }),
      reduce ? 0 : 450
    );
  }
}

export function TrialCta({
  children,
  className = '',
  tone = 'dark',
  where,
  compact = false,
}: {
  children: React.ReactNode;
  className?: string;
  tone?: 'dark' | 'emerald' | 'light';
  where: string;
  compact?: boolean;
}) {
  const tones = {
    dark: 'bg-slate-900 text-white hover:bg-slate-800 focus-visible:outline-slate-900',
    emerald: 'bg-emerald-600 text-white hover:bg-emerald-500 focus-visible:outline-emerald-600',
    light: 'bg-white text-slate-900 hover:bg-emerald-50 focus-visible:outline-white',
  } as const;
  return (
    <a
      href={`#${SIGNUP_SECTION_ID}`}
      onClick={goToSignup}
      data-testid={`trial-cta-${where}`}
      className={`inline-flex items-center justify-center gap-2 font-semibold shadow-sm transition focus-visible:outline-2 focus-visible:outline-offset-2 ${
        compact ? 'h-9 rounded-xl px-4 text-sm' : 'h-12 rounded-2xl px-6 text-base'
      } ${tones[tone]} ${className}`}
    >
      {children}
      {!compact && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
    </a>
  );
}

export function TrialHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight sm:text-xl">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sm text-white">
            EA
          </span>
          EstimateAce
        </Link>
        <div className="flex items-center gap-4">
          <Link href="/" className="text-sm font-semibold text-slate-600 hover:text-slate-900">
            Log in
          </Link>
          <TrialCta where="header" tone="emerald" compact>
            Start free
          </TrialCta>
        </div>
      </div>
    </header>
  );
}

export function TrialHero({
  offer,
  trialLabel,
  offerFull,
  standardTrialHref,
}: {
  offer: LandingOffer;
  trialLabel: string;
  offerFull: boolean;
  standardTrialHref: string;
}) {
  const copy = heroCopy(offer, trialLabel, offerFull);
  return (
    <section
      aria-labelledby="trial-hero-title"
      className="relative overflow-hidden bg-gradient-to-b from-emerald-50 via-white to-white"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 right-[-6rem] h-72 w-72 rounded-full bg-emerald-200/40 blur-3xl"
      />
      <div className="relative mx-auto grid max-w-5xl items-center gap-10 px-4 pb-14 pt-8 sm:pt-12 md:grid-cols-[1.15fr_1fr] md:gap-8 md:pb-20">
        <div>
          {copy.badge && (
            <p
              data-testid="trial-hero-badge"
              className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-white px-3 py-1 text-xs font-bold uppercase tracking-wide text-emerald-700"
            >
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
              {copy.badge}
            </p>
          )}
          <h1
            id="trial-hero-title"
            className="mt-4 text-[2rem] font-extrabold leading-[1.1] tracking-tight text-slate-900 sm:text-5xl"
          >
            {copy.headline}
            {copy.highlight && (
              <>
                {' '}
                <span className="text-emerald-600">{copy.highlight}</span>
              </>
            )}
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">{copy.sub}</p>
          <ul className="mt-5 space-y-2 text-sm font-medium text-slate-700">
            {copy.points.map((p) => (
              <li key={p} className="flex items-center gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                  <Check className="h-3 w-3" aria-hidden="true" />
                </span>
                {p}
              </li>
            ))}
          </ul>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
            {offer === '6mo' && offerFull ? (
              <Link
                href={standardTrialHref}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl bg-slate-900 px-6 text-base font-semibold text-white shadow-sm hover:bg-slate-800"
              >
                {copy.cta}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            ) : (
              <TrialCta where="hero" tone="emerald" className="w-full sm:w-auto">
                {copy.cta}
              </TrialCta>
            )}
            <a
              href="#how-it-works"
              className="inline-flex h-12 items-center justify-center rounded-2xl px-4 text-sm font-semibold text-slate-700 underline-offset-4 hover:underline"
            >
              See how it works
            </a>
          </div>
        </div>
        <EstimateMockup />
      </div>
    </section>
  );
}

const FEATURE_ICONS: Record<FeatureId, React.ReactNode> = {
  'estimates-invoices': <FileText className="h-5 w-5" aria-hidden="true" />,
  'ai-help': <Sparkles className="h-5 w-5" aria-hidden="true" />,
  'lidar-scan': <ScanLine className="h-5 w-5" aria-hidden="true" />,
  photos: <Images className="h-5 w-5" aria-hidden="true" />,
  'approve-pay': <CreditCard className="h-5 w-5" aria-hidden="true" />,
  'crew-calendar': <BellRing className="h-5 w-5" aria-hidden="true" />,
};

export function TrialFeatures() {
  return (
    <section aria-labelledby="trial-features-title" className="bg-white py-14 sm:py-20">
      <div className="mx-auto max-w-5xl px-4">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-600">What you get</p>
        <h2 id="trial-features-title" className="mt-2 text-2xl font-bold tracking-tight sm:text-4xl">
          Everything for quoting and getting paid
        </h2>
        <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <li
              key={f.id}
              data-feature={f.id}
              className="flex flex-col rounded-3xl border border-slate-200 bg-slate-50/60 p-5"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                {FEATURE_ICONS[f.id]}
              </span>
              <h3 className="mt-4 text-lg font-bold text-slate-900">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.body}</p>
              {f.note && <p className="mt-3 text-xs leading-relaxed text-slate-500">{f.note}</p>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function TrialShowcase() {
  const items = [
    {
      mock: <ClientApproveMockup />,
      title: 'What your customer sees',
      body: 'A clean page to review the work, approve it and pay the deposit.',
    },
    {
      mock: <PhotoViewerMockup />,
      title: 'Photos they can tap to enlarge',
      body: 'Full screen, swipe between photos, zoom in on the details.',
    },
    {
      mock: <RoomScanMockup />,
      title: 'Measure a room on a Pro iPhone or iPad Pro',
      body: 'LiDAR fills in the measurements. Prefer to type them? That works too.',
    },
  ];
  return (
    <section aria-labelledby="trial-showcase-title" className="bg-slate-900 py-14 text-white sm:py-20">
      <div className="mx-auto max-w-5xl px-4">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-400">A look inside</p>
        <h2 id="trial-showcase-title" className="mt-2 text-2xl font-bold tracking-tight sm:text-4xl">
          Built for the job site and the customer
        </h2>
        <p className="mt-2 max-w-xl text-sm text-slate-300">
          Illustrations of EstimateAce screens with sample data.
        </p>
        <div
          tabIndex={0}
          role="region"
          aria-label="Screens from EstimateAce (scroll sideways on a phone)"
          className="-mx-4 mt-10 flex snap-x snap-mandatory gap-5 overflow-x-auto px-4 pb-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 md:mx-0 md:grid md:grid-cols-3 md:gap-6 md:overflow-visible md:px-0"
        >
          {items.map((it) => (
            <div key={it.title} className="flex w-[78%] max-w-[19rem] shrink-0 snap-center flex-col md:w-auto md:max-w-none">
              {it.mock}
              <h3 className="mt-5 text-center text-base font-bold">{it.title}</h3>
              <p className="mx-auto mt-1 max-w-[19rem] text-center text-sm text-slate-300">{it.body}</p>
            </div>
          ))}
        </div>
        <div className="mt-8">
          <TrialCta where="showcase" tone="emerald" className="w-full sm:w-auto">
            Start free
          </TrialCta>
        </div>
      </div>
    </section>
  );
}

export function TrialSteps({ offer }: { offer: LandingOffer }) {
  return (
    <section id="how-it-works" aria-labelledby="trial-steps-title" className="scroll-mt-16 bg-white py-14 sm:py-20">
      <div className="mx-auto max-w-5xl px-4">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-600">How it works</p>
        <h2 id="trial-steps-title" className="mt-2 text-2xl font-bold tracking-tight sm:text-4xl">
          From sign-up to paid in 3 steps
        </h2>
        <ol className="mt-8 grid gap-4 md:grid-cols-3">
          {steps(offer).map((s) => (
            <li key={s.n} className="rounded-3xl border border-slate-200 p-5">
              <span
                aria-hidden="true"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-600 text-base font-bold text-white"
              >
                {s.n}
              </span>
              <h3 className="mt-4 text-lg font-bold text-slate-900">
                <span className="sr-only">Step {s.n}: </span>
                {s.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="mt-8">
          <TrialCta where="steps" tone="dark" className="w-full sm:w-auto">
            Get started
          </TrialCta>
        </div>
      </div>
    </section>
  );
}

export function TrialFaq({
  offer,
  trialLabel,
  trialDays,
}: {
  offer: LandingOffer;
  trialLabel: string;
  trialDays: number;
}) {
  return (
    <section aria-labelledby="trial-faq-title" className="bg-white py-14 sm:py-20">
      <div className="mx-auto max-w-2xl px-4">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-600">Questions</p>
        <h2 id="trial-faq-title" className="mt-2 text-2xl font-bold tracking-tight sm:text-4xl">
          Quick answers
        </h2>
        <div className="mt-6 divide-y divide-slate-200 rounded-3xl border border-slate-200">
          {faqItems(offer, trialLabel, trialDays).map((item) => (
            <details key={item.q} className="group px-5 py-4 open:bg-slate-50/70">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg text-left text-base font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-600 [&::-webkit-details-marker]:hidden">
                {item.q}
                <ChevronDown
                  className="h-5 w-5 shrink-0 text-slate-500 transition group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function TrialFooter() {
  return (
    <footer className="border-t border-slate-200 bg-white py-8 text-center text-sm text-slate-500">
      <nav aria-label="Footer" className="flex items-center justify-center gap-5">
        <Link href="/terms" className="hover:text-slate-900 hover:underline">
          Terms
        </Link>
        <Link href="/privacy" className="hover:text-slate-900 hover:underline">
          Privacy
        </Link>
        <Link href="/" className="hover:text-slate-900 hover:underline">
          Log in
        </Link>
      </nav>
    </footer>
  );
}
