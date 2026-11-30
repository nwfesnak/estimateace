import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const lib = await jiti.import(path.join(root, 'lib/whats-included.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const PAGE = 'website/whats-included.html';

test('shared URL points at the public marketing page', () => {
  assert.equal(lib.WHATS_INCLUDED_URL, 'https://estimateace.com/whats-included.html');
  assert.match(lib.WHATS_INCLUDED_LABEL, /See what's included/i);
});

test("what's included page lists AI credits, every AI tool, add-ons, and reset notes", () => {
  const html = src(PAGE);
  assert.doesNotMatch(html, /DRAFT NUMBERS/i);
  assert.match(html, /Limited free trials remain/);
  assert.match(html, /\$29\.99/);
  assert.match(html, /1,000 EA credits for AI each month/);
  for (const tool of ['AI quotes', 'Photo estimates', 'Photo analysis', 'Line rewrites', 'Receipt scans', 'Job renders', 'Language translation', 'In-app receptionist messages']) {
    assert.match(html, new RegExp(`<li class="ai-tool"><strong[^>]*>${tool}</strong>`));
  }
  assert.doesNotMatch(html, /60 text AI quotes|20 photo estimates|15 single-photo/);
  assert.doesNotMatch(html, /\bTranslations?\b/, "say 'Language translation'");
  assert.match(html, /\$49\.99/);
  assert.match(html, /100 minutes\/month \(30\/day max\)/);
  assert.match(html, /Add more credits anytime/);
  assert.doesNotMatch(html, /\$7\.99|\$9\.99|\$4\.99|Photo pack|Render pack|Estimate pack/);
  assert.match(html, /\+50 AI receptionist minutes/);
  assert.match(html, /\$19\.99/);
  assert.match(html, /reset each billing month/i);
  assert.match(html, /Credits reset each billing month\./);
  assert.match(html, /A free trial covers the EstimateAce membership only/);
  // Nathan 2026-11-29: no trial lengths, promo names, or trial allowance numbers on this page.
  assert.doesNotMatch(html, /6-month|14-day|2-month|demo pool|signup anniversary|promo/i);
  // Crew member add-on block
  assert.match(html, /id="crew-member"/);
  assert.match(html, /Crew member — \$14\.99\/month per crew member/);
  assert.match(html, /Plus\+Jakarta\+Sans/);
  assert.match(html, /css\/style\.css/);
  assert.match(html, /site-header/);
  assert.match(html, /site-footer/);
});

test('pricing, footer, trial, and Profile Billing link to the page', () => {
  const pricing = src('website/pricing.php');
  assert.match(pricing, /href="\/whats-included\.html"/);
  assert.match(pricing, /See what's included/);
  assert.doesNotMatch(pricing, /Same unlimited AI usage/);
  assert.match(pricing, /Same 1,000 EA credits for AI each month/);
  assert.doesNotMatch(pricing, /AI allowances?/i, 'pricing says EA credits, not allowances');
  assert.match(pricing, /1,000 EA credits for AI each month/);
  assert.match(pricing, /Limited free trials remain/);

  for (const f of ['app/trial/page.tsx', 'app/page.tsx']) assert.doesNotMatch(src(f), /monthly AI allowances/, f);

  const footer = src('website/includes/footer.php');
  assert.match(footer, /href="\/whats-included\.html"/);

  const trial = src('app/trial/page.tsx');
  assert.match(trial, /WHATS_INCLUDED_URL/);
  assert.match(trial, /data-testid="whats-included-link"/);
  assert.match(trial, /Limited free trials remain/);

  const billing = src('app/page.tsx');
  assert.match(billing, /WHATS_INCLUDED_URL/);
  assert.match(billing, /data-testid="whats-included-link"/);
  assert.match(billing, /openExternalUrl\(WHATS_INCLUDED_URL\)/);
});
