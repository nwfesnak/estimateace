/**
 * Illustrative UI mockups for the /trial landing page. Pure CSS/SVG (no images, no
 * dependencies). They depict real EstimateAce screens; the names and numbers are made-up
 * sample data and every mockup is labelled "Sample" for screen readers and sighted users.
 */
import * as React from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, CreditCard, Landmark, Sparkles, X, ZoomIn } from 'lucide-react';

function Frame({
  label,
  children,
  className = '',
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <figure
      role="img"
      aria-label={label}
      className={`mx-auto w-full max-w-[19rem] ${className}`}
    >
      <div className="rounded-[2rem] border-[7px] border-slate-900 bg-slate-900 shadow-xl shadow-slate-900/20 overflow-hidden">
        <div aria-hidden="true" className="bg-white">
          {children}
        </div>
      </div>
    </figure>
  );
}

function Row({ left, sub, right }: { left: string; sub?: string; right: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 border-b border-slate-100 last:border-0">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-slate-800 leading-tight">{left}</p>
        {sub && <p className="text-[11px] text-slate-500 mt-0.5">{sub}</p>}
      </div>
      <p className="text-[13px] font-semibold text-slate-800 tabular-nums shrink-0">{right}</p>
    </div>
  );
}

/** The contractor's estimate screen. */
export function EstimateMockup() {
  return (
    <Frame label="Sample estimate screen in EstimateAce with three line items and a deposit">
      <div className="px-4 pt-3 pb-4">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-600">Estimate</p>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
            <Sparkles className="h-3 w-3" /> AI photo estimate
          </span>
        </div>
        <p className="mt-1 text-base font-bold text-slate-900">Sample customer</p>
        <p className="text-[11px] text-slate-500">123 Example St</p>
        <div className="mt-3">
          <Row left="Pressure wash driveway" sub="450 sq ft × $0.40/sq ft" right="$180.00" />
          <Row left="Paint exterior trim" right="$850.00" />
          <Row left="Gutter cleaning" right="$120.00" />
        </div>
        <div className="mt-2 flex items-center justify-between text-sm">
          <span className="font-semibold text-slate-700">Total</span>
          <span className="font-bold text-slate-900 tabular-nums">$1,150.00</span>
        </div>
        <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
          <span>Deposit (25%)</span>
          <span className="tabular-nums">$287.50</span>
        </div>
        <div className="mt-4 rounded-xl bg-slate-900 py-2.5 text-center text-sm font-semibold text-white">
          Send estimate
        </div>
        <p className="mt-2 text-center text-[10px] text-slate-400">Sample data</p>
      </div>
    </Frame>
  );
}

/** What the customer sees: review, approve, pay the deposit. */
export function ClientApproveMockup() {
  return (
    <Frame label="Sample customer approval page: photos, deposit, an Approve estimate button and a Pay button">
      <div>
        <div className="bg-emerald-600 px-4 py-3 text-white">
          <p className="text-[11px] text-emerald-100">Review this estimate</p>
          <p className="text-base font-bold leading-tight">Sample Co.</p>
        </div>
        <div className="px-4 py-3">
          <div className="flex gap-1.5">
            {['from-sky-200 to-sky-400', 'from-amber-200 to-orange-300', 'from-emerald-200 to-teal-400'].map((g, i) => (
              <div
                key={i}
                className={`relative h-14 flex-1 rounded-lg bg-gradient-to-br ${g} flex items-center justify-center`}
              >
                <Camera className="h-4 w-4 text-white/90" />
                {i === 1 && (
                  <span className="absolute bottom-1 right-1 rounded-full bg-black/55 p-0.5">
                    <ZoomIn className="h-3 w-3 text-white" />
                  </span>
                )}
              </div>
            ))}
          </div>
          <p className="mt-1 text-[11px] font-medium text-emerald-700">Tap a photo to enlarge</p>
          <div className="mt-2">
            <Row left="Pressure wash driveway" right="$180.00" />
            <Row left="Paint exterior trim" right="$850.00" />
            <Row left="Gutter cleaning" right="$120.00" />
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-slate-200 pt-2 text-sm text-emerald-800">
            <span>Deposit (25%)</span>
            <span className="font-semibold tabular-nums">$287.50</span>
          </div>
          <div className="mt-3 rounded-xl border-2 border-emerald-600 py-2 text-center text-sm font-semibold text-emerald-700">
            <Check className="mr-1 inline h-4 w-4" />
            Approve estimate
          </div>
          <div className="mt-2 rounded-xl bg-emerald-600 py-2.5 text-center text-sm font-semibold text-white">
            Pay $287.50
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1"><CreditCard className="h-3.5 w-3.5" /> Card</span>
            <span>Apple Pay</span>
            <span>Google Pay</span>
            <span className="inline-flex items-center gap-1"><Landmark className="h-3.5 w-3.5" /> Bank</span>
          </div>
          <p className="mt-2 text-center text-[10px] text-slate-400">Sample data</p>
        </div>
      </div>
    </Frame>
  );
}

/** Full-screen photo viewer. */
export function PhotoViewerMockup() {
  return (
    <Frame label="Sample full-screen photo viewer showing photo 2 of 5 with a close button and arrows">
      <div className="relative h-[19rem] bg-black">
        <div className="absolute inset-3 rounded-xl bg-gradient-to-br from-amber-200 via-orange-300 to-rose-300" />
        <div className="absolute left-5 top-5 rounded-full bg-black/60 px-2.5 py-0.5 text-xs font-semibold text-white">
          2 / 5
        </div>
        <div className="absolute right-5 top-5 rounded-full bg-black/60 p-1.5 text-white">
          <X className="h-4 w-4" />
        </div>
        <div className="absolute left-5 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white">
          <ChevronLeft className="h-4 w-4" />
        </div>
        <div className="absolute right-5 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white">
          <ChevronRight className="h-4 w-4" />
        </div>
        <div className="absolute bottom-5 left-0 right-0 text-center text-[11px] text-white/80">
          Swipe, pinch or double-tap to zoom
        </div>
      </div>
    </Frame>
  );
}

/** LiDAR room scan result. */
export function RoomScanMockup() {
  const stats: Array<[string, string]> = [
    ['Floor area', '180 sq ft'],
    ['Wall area', '420 sq ft'],
    ['Perimeter', '54 ft'],
    ['Ceiling height', '8 ft'],
    ['Doors', '2'],
    ['Windows', '3'],
  ];
  return (
    <Frame label="Sample room scan result: floor and wall area, perimeter, ceiling height, doors and windows">
      <div className="px-4 pt-3 pb-4">
        <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-600">Room scan (LiDAR)</p>
        <div className="mt-2 rounded-xl bg-slate-900 p-3">
          <svg viewBox="0 0 200 110" className="w-full" fill="none">
            <path d="M20 90 L20 30 L100 12 L180 30 L180 90 L100 104 Z" stroke="#34d399" strokeWidth="2.5" strokeLinejoin="round" />
            <path d="M20 30 L100 48 L180 30 M100 48 L100 104" stroke="#34d399" strokeWidth="1.5" strokeOpacity=".55" />
            <rect x="46" y="52" width="16" height="22" rx="2" stroke="#fbbf24" strokeWidth="2" />
            <rect x="136" y="46" width="22" height="16" rx="2" stroke="#38bdf8" strokeWidth="2" />
          </svg>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-3">
          {stats.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between border-b border-slate-100 py-1.5">
              <dt className="text-[11px] text-slate-500">{k}</dt>
              <dd className="text-[13px] font-semibold text-slate-800 tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-center text-xs font-medium text-emerald-800">
          LiDAR: 180 sf floor · 420 sf walls · 54 LF · 8′ ceiling
        </p>
        <p className="mt-2 text-center text-[10px] text-slate-400">Sample data. You can edit every figure.</p>
      </div>
    </Frame>
  );
}
