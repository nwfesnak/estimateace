'use client';

import { useSyncExternalStore } from 'react';
import { getQuoteOfTheDay, type DailyQuote } from '@/lib/quote-of-the-day';

/**
 * Login-page "Quote of the day".
 * The server snapshot is "no quote yet", and React uses it for the hydration render,
 * so the server HTML and the first client render match; the real quote is picked right
 * after hydration. Choosing it during render would hydrate with a different quote than
 * the prerendered HTML whenever the UTC date has rolled over since the last build —
 * React error #418.
 */
const subscribe = () => () => {};
const getClientQuote = (): DailyQuote | null => getQuoteOfTheDay();
const getServerQuote = (): DailyQuote | null => null;

export function QuoteOfTheDay() {
  const quote = useSyncExternalStore(subscribe, getClientQuote, getServerQuote);

  return (
    <div className="mb-5 rounded-xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 px-4 py-3.5 text-center shadow-sm">
      <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-700 mb-1.5">
        Quote of the day
      </p>
      <p className="text-sm sm:text-[15px] text-[#1e293b] leading-relaxed font-medium italic">
        {quote ? `“${quote.text}”` : ' '}
      </p>
      {quote?.author ? (
        <p className="text-xs text-emerald-800/80 mt-2 font-medium">— {quote.author}</p>
      ) : (
        <p className="text-[10px] text-emerald-700/70 mt-2">New inspiration every day</p>
      )}
    </div>
  );
}
