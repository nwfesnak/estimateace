// The login "Quote of the day" must not be chosen during render (hydration #418).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(root, p), 'utf8');

test('login page renders QuoteOfTheDay; the quote is chosen after hydration', () => {
  const page = src('app/page.tsx');
  assert.match(page, /<QuoteOfTheDay \/>/);
  assert.doesNotMatch(page, /getQuoteOfTheDay\(/);

  const comp = src('components/QuoteOfTheDay.tsx');
  assert.match(comp, /useSyncExternalStore\(subscribe, getClientQuote, getServerQuote\)/);
  assert.match(comp, /getServerQuote = \(\): DailyQuote \| null => null/);
});
