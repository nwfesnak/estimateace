// Run: node --test scripts/test-live-material-prices.test.mjs
// Live material prices on AI Price Quote (Nathan 2026-12-11). Mocked fetch only — no real xAI calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const L = await jiti.import(path.join(root, 'lib/live-material-prices.ts'));
const SH = await jiti.import(path.join(root, 'lib/live-materials-shared.ts'));
const SET = await jiti.import(path.join(root, 'lib/live-material-setting.ts'));
const A = await jiti.import(path.join(root, 'lib/ai-allowance.ts'));
const S = await jiti.import(path.join(root, 'lib/ai-allowance-store.ts'));
const CD = await jiti.import(path.join(root, 'lib/client-estimate-display.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const HD = 'https://www.homedepot.com/p/Behr-Premium-Plus-1-gal-Eggshell-Interior-Paint/300';
const LOWES = 'https://www.lowes.com/pd/Sheetrock-1-2-in-x-4-ft-x-8-ft-Drywall/1000';

function quoteFixture() {
  return {
    templateId: 'paint_interior_walls',
    suggestedQty: 800,
    unit: 'SF',
    unitPrice: 2.86,
    total: 2288,
    billingMode: 'sqft',
    materials: [
      { description: 'Interior latex paint (2 coats)', qty: 5, unit: 'gallon', unitPrice: 40, total: 200 },
      { description: '1/2" drywall 4x8', qty: 4, unit: 'sheet', unitPrice: 15, total: 60 },
      { description: 'Tape, rollers, brushes, drop cloths & supplies', qty: 1, unit: 'lot', unitPrice: 111.6, total: 111.6 },
    ],
    laborBreakdown: { description: 'Prep, paint, cleanup', hours: 14.5, rate: 129.39, total: 1876.15 },
    materialsCostTotal: 371.6,
    laborCostTotal: 1876.15,
    breakdown: 'Interior wall paint',
    confidence: 'high',
    factsUsed: { wallSqft: 800 },
  };
}
const regional = { city: 'Charlotte', state: 'NC', label: 'Charlotte, NC, 28202' };

/** xAI Responses-shaped body. */
function xaiBody(items, citations) {
  return {
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({ items }),
            annotations: citations.slice(1).map((url) => ({ type: 'url_citation', url })),
          },
        ],
      },
    ],
    citations: citations.slice(0, 1),
  };
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), init });
    return handler(url, init);
  };
  fn.calls = calls;
  return fn;
}
const ok = (json) => new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });

function deps(overrides = {}) {
  const log = { reserved: 0, refunded: 0, daily: 0 };
  const d = {
    apiKey: 'test-key',
    now: () => new Date('2026-12-11T21:30:00Z'),
    allowPerMinute: () => true,
    reserveDailyExtra: async () => {
      log.daily += 1;
      return null;
    },
    reserveExtraCredits: async () => {
      log.reserved += 1;
      return null;
    },
    refundExtraCredits: async () => {
      log.refunded += 1;
    },
    ...overrides,
  };
  return { d, log };
}

const run = (fetchImpl, over = {}) => {
  const { d, log } = deps({ fetchImpl, ...over });
  return L.runLiveMaterialsQuote({ quote: quoteFixture(), regional, savedLaborRate: false, extraCredits: A.LIVE_QUOTE_CREDITS.searchExtra, deps: d }).then((r) => ({ r, log }));
};

test('constants: grok-4.7, HD + Lowe\'s, top 6, 35s, 0.4–2.5 band, 35 = 2 + 33 credits, 3/day units, 3/min', () => {
  assert.equal(SH.LIVE_QUOTE_SEARCH_MODEL, 'grok-4.7');
  assert.deepEqual([...SH.LIVE_QUOTE_ALLOWED_DOMAINS], ['homedepot.com', 'lowes.com']);
  assert.equal(SH.LIVE_QUOTE_MAX_MATERIALS, 6);
  assert.equal(SH.LIVE_QUOTE_TIMEOUT_MS, 35000);
  assert.deepEqual({ ...SH.LIVE_QUOTE_PRICE_BAND }, { min: 0.4, max: 2.5 });
  assert.deepEqual({ ...SH.LIVE_QUOTE_LIMITS }, { dailyCapCost: 3, perMinute: 3 });
  assert.equal(A.LIVE_QUOTE_CREDIT_COST, 35);
  assert.deepEqual({ ...A.LIVE_QUOTE_CREDITS }, { total: 35, upfront: 2, searchExtra: 33 });
  assert.equal(A.creditCost('live_quote'), A.LIVE_QUOTE_CREDITS.total);
  assert.equal(A.creditCost('text_quote'), A.LIVE_QUOTE_CREDITS.upfront);
  assert.equal(A.LIVE_QUOTE_CREDITS.upfront + A.LIVE_QUOTE_CREDITS.searchExtra, A.LIVE_QUOTE_CREDITS.total);
  assert.equal(SH.LIVE_PRICES_UNAVAILABLE_NOTE, 'Live prices unavailable, used built-in pricing.');
});

test('success: cited, in-band prices go live; labor stays built-in; no 18–42% clamp', async () => {
  const f = mockFetch(() =>
    ok(
      xaiBody(
        [
          { index: 0, productName: 'Behr Premium Plus 1 gal', url: `${HD}?store=1234#reviews`, unitPrice: 38.98 },
          { index: 1, productName: 'Sheetrock 4x8', url: LOWES, unitPrice: '$16.48' },
        ],
        [HD, LOWES]
      )
    )
  );
  const { r, log } = await run(f);
  assert.equal(f.calls.length, 1);
  const body = f.calls[0].body;
  assert.equal(f.calls[0].url, 'https://api.x.ai/v1/responses');
  assert.equal(body.model, 'grok-4.7');
  assert.deepEqual(body.tools[0].filters.allowed_domains, ['homedepot.com', 'lowes.com']);
  assert.equal(body.tools[0].type, 'web_search');
  assert.equal(body.tools[0].user_location.region, 'NC');
  assert.ok(!/Tape, rollers/.test(body.input[1].content), 'lump "lot" supplies are not searched');
  assert.ok(f.calls[0].init.signal, 'request has an abort signal');

  assert.equal(r.meta.status, 'live');
  assert.equal(r.meta.liveCount, 2);
  assert.equal(r.meta.extraCreditsCharged, 33);
  assert.equal(log.reserved, 1);
  assert.equal(log.refunded, 0);
  assert.equal(log.daily, 1);
  const [paint, drywall, supplies] = r.fields.materials;
  assert.deepEqual(
    [paint.priceSource, paint.store, paint.url, paint.unitPrice, paint.total],
    ['live', 'Home Depot', 'https://www.homedepot.com/p/Behr-Premium-Plus-1-gal-Eggshell-Interior-Paint/300', 38.98, 194.9]
  );
  assert.deepEqual([drywall.store, drywall.unitPrice, drywall.total], ["Lowe's", 16.48, 65.92]);
  assert.equal(supplies.priceSource, 'builtin');
  assert.equal(supplies.unitPrice, 111.6);
  assert.equal(paint.checkedAt, '2026-12-11T21:30:00.000Z');
  // Labor untouched (built-in), total = live materials + built-in labor
  assert.deepEqual(r.fields.laborBreakdown, quoteFixture().laborBreakdown);
  assert.equal(r.fields.materialsCostTotal, 372.42);
  assert.equal(r.fields.total, 2248.57);
  assert.equal(r.fields.unitPrice, 2.81);
  assert.match(r.meta.laborLabel, /^Built-in regional pricing \(Charlotte, NC/);
});

test('bad URL not in citations (and off-domain URL) keeps the built-in price', async () => {
  const fake = 'https://www.homedepot.com/p/Not-Actually-Visited/999';
  const f = mockFetch(() =>
    ok(
      xaiBody(
        [
          { index: 0, url: fake, unitPrice: 38 },
          { index: 1, url: 'https://www.amazon.com/drywall', unitPrice: 15 },
        ],
        [HD]
      )
    )
  );
  const { r, log } = await run(f);
  assert.equal(r.fields, null);
  assert.equal(r.meta.status, 'fallback');
  assert.equal(r.meta.reason, 'empty');
  assert.equal(r.meta.note, SH.LIVE_PRICES_UNAVAILABLE_NOTE);
  assert.equal(log.refunded, 1, 'extra credits refunded');
  const v = L.validateLivePrices(
    [
      { index: 0, url: fake, unitPrice: 38 },
      { index: 1, url: 'https://www.amazon.com/drywall', unitPrice: 15 },
    ],
    quoteFixture().materials,
    [0, 1],
    [HD]
  );
  assert.deepEqual(v.rejected.map((x) => x.reason), ['not_cited', 'bad_url']);
});

test('out-of-band price is rejected; the other item still goes live (partial)', async () => {
  const f = mockFetch(() =>
    ok(
      xaiBody(
        [
          { index: 0, url: HD, unitPrice: 189.0 }, // 5-gal bucket misread as per-gallon: 4.7× built-in
          { index: 1, url: LOWES, unitPrice: 16.48 },
        ],
        [HD, LOWES]
      )
    )
  );
  const { r, log } = await run(f);
  assert.equal(r.meta.status, 'partial');
  assert.equal(r.meta.liveCount, 1);
  assert.equal(r.fields.materials[0].priceSource, 'builtin');
  assert.equal(r.fields.materials[0].unitPrice, 40);
  assert.equal(r.fields.materials[1].priceSource, 'live');
  assert.equal(log.refunded, 0, 'some live prices → the 33 reserved credits are kept');
  // Edges of the band
  const mats = quoteFixture().materials;
  const band = (p) => L.validateLivePrices([{ index: 0, url: HD, unitPrice: p }], mats, [0], [HD]).accepted.length;
  assert.equal(band(16), 1); // 0.4×
  assert.equal(band(15.99), 0);
  assert.equal(band(100), 1); // 2.5×
  assert.equal(band(100.01), 0);
});

test('timeout falls back to built-in pricing and refunds the 33 reserved credits', async () => {
  const f = mockFetch(
    (_u, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      })
  );
  const { r, log } = await run(f, { timeoutMs: 30 });
  assert.equal(r.fields, null);
  assert.equal(r.meta.reason, 'timeout');
  assert.equal(r.meta.note, SH.LIVE_PRICES_UNAVAILABLE_NOTE);
  assert.equal(log.refunded, 1);
});

test('402 insufficient credits: no search, built-in quote, nothing extra charged', async () => {
  const f = mockFetch(() => ok({}));
  const { r, log } = await run(f, {
    reserveExtraCredits: async () => new Response(JSON.stringify({ error: 'AI credits used up' }), { status: 402 }),
  });
  assert.equal(f.calls.length, 0);
  assert.equal(r.fields, null);
  assert.equal(r.meta.reason, 'credits');
  assert.equal(r.meta.extraCreditsCharged, 0);
  assert.equal(r.meta.note, `${SH.LIVE_PRICES_UNAVAILABLE_NOTE} Live prices need 33 more AI credits.`);
  assert.equal(log.refunded, 0);
});

test('empty result (no items / no JSON / HTTP error) falls back and refunds', async () => {
  for (const handler of [
    () => ok(xaiBody([], [HD])),
    () => ok({ output: [{ content: [{ type: 'output_text', text: 'I could not find these.' }] }] }),
    () => new Response('{}', { status: 500 }),
  ]) {
    const f = mockFetch(handler);
    const { r, log } = await run(f);
    assert.equal(r.fields, null);
    assert.ok(['empty', 'error'].includes(r.meta.reason));
    assert.equal(r.meta.note, SH.LIVE_PRICES_UNAVAILABLE_NOTE);
    assert.equal(log.refunded, 1);
  }
});

test('per-minute limit, daily cap and missing key skip the search before any credits', async () => {
  for (const [over, reason] of [
    [{ allowPerMinute: () => false }, 'rate_limit'],
    [{ reserveDailyExtra: async () => new Response('{}', { status: 429 }) }, 'daily_cap'],
    [{ apiKey: '' }, 'not_configured'],
  ]) {
    const f = mockFetch(() => ok({}));
    const { r, log } = await run(f, over);
    assert.equal(r.meta.reason, reason);
    assert.equal(f.calls.length, 0);
    assert.equal(log.reserved, 0);
  }
});

test('top 6 materials by dollar value are searched', () => {
  const mats = Array.from({ length: 9 }, (_, i) => ({ description: `M${i}`, qty: 1, unit: 'ea', unitPrice: i + 1, total: i + 1 }));
  assert.deepEqual(L.pickMaterialsForSearch(mats), [8, 7, 6, 5, 4, 3]);
});

// ---- Profile toggle (default OFF) + server enforcement + the 35-credit charge ----

function settingsAdmin(profile) {
  return {
    from: () => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: profile === undefined ? null : { profile }, error: null }) };
      return q;
    },
  };
}

test('setting: OFF by default, ON only when explicitly true', async () => {
  assert.equal(SH.liveMaterialPricesEnabled({}), false);
  assert.equal(SH.liveMaterialPricesEnabled({ liveMaterialPricesEnabled: 'true' }), false);
  assert.equal(SH.liveMaterialPricesEnabled({ liveMaterialPricesEnabled: true }), true);
  assert.equal(await SET.loadLiveMaterialPricesEnabled('o1', settingsAdmin(undefined)), false);
  assert.equal(await SET.loadLiveMaterialPricesEnabled('o1', settingsAdmin({ company: 'X' })), false);
  assert.equal(await SET.loadLiveMaterialPricesEnabled('o1', settingsAdmin({ liveMaterialPricesEnabled: true })), true);
  assert.equal(await SET.loadLiveMaterialPricesEnabled('o1', null), false);
  assert.equal(SH.LIVE_PRICES_SETTING_LABEL, 'Live online material prices');
  assert.equal(
    SH.LIVE_PRICES_SETTING_HELP,
    'Searches online stores for current material prices. Labor still uses built-in regional rates. Uses 35 EA credits per quote instead of 2.'
  );
  assert.equal(SH.LIVE_PRICES_BUTTON_HINT, 'Live prices · 35 credits');
});

/** Simulates the route's credit flow with the real allowance store + a fake Supabase. */
async function routeFlow({ settingOn, requested = true, fetchImpl }) {
  const counts = [];
  const refunds = [];
  const admin = {
    from: () => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }) };
      return q;
    },
    rpc: async (name, args) => {
      if (name === 'ai_usage_reserve') counts.push(args.p_count);
      if (name === 'ai_usage_refund') refunds.push(args.p_count);
      return { data: [{ allowed: true, used: 0, bonus: 0 }], error: null };
    },
  };
  const env = {};
  const request = new Request('https://app.test/api/ai-quote', { method: 'POST' });
  // Up front, exactly as the route does today: text_quote (2).
  await S.reserveAiAllowance(request, 'owner-1', 'text_quote', undefined, { admin, env });
  const live = await L.maybeRunLiveMaterialsQuote({
    requested,
    hasPhoto: false,
    resolveOwnerId: async () => 'owner-1',
    settingEnabled: (id) => SET.loadLiveMaterialPricesEnabled(id, settingsAdmin(settingOn ? { liveMaterialPricesEnabled: true } : {})),
    quote: quoteFixture(),
    regional,
    savedLaborRate: false,
    extraCredits: A.LIVE_QUOTE_CREDITS.searchExtra,
    deps: () => ({
      apiKey: 'test-key',
      fetchImpl,
      allowPerMinute: () => true,
      reserveDailyExtra: async () => null,
      reserveExtraCredits: () => S.reserveAiAllowance(request, 'owner-1', 'live_quote', A.LIVE_QUOTE_CREDITS.searchExtra, { admin, env }),
      refundExtraCredits: () => S.refundAiAllowanceFeature(request, 'live_quote', admin),
    }),
  });
  const charged = counts.reduce((a, b) => a + b, 0) - refunds.reduce((a, b) => a + b, 0);
  return { live, charged, counts, refunds, request };
}

test('toggle OFF: text path unchanged — no search, no live fields, 2 credits (even if the client asks)', async () => {
  const f = mockFetch(() => ok(xaiBody([{ index: 0, url: HD, unitPrice: 38 }], [HD])));
  const off = await routeFlow({ settingOn: false, fetchImpl: f });
  assert.equal(off.live, null);
  assert.equal(f.calls.length, 0);
  assert.equal(off.charged, 2);
  assert.deepEqual(off.counts, [2]);
  const notAsked = await routeFlow({ settingOn: true, requested: false, fetchImpl: f });
  assert.equal(notAsked.live, null);
  assert.equal(notAsked.charged, 2);
  assert.equal(f.calls.length, 0);
});

test('toggle ON: live path charges 35 credits (2 + 33); a failed search refunds only the 33', async () => {
  const good = mockFetch(() => ok(xaiBody([{ index: 0, url: HD, unitPrice: 38 }], [HD])));
  const on = await routeFlow({ settingOn: true, fetchImpl: good });
  assert.equal(good.calls.length, 1);
  assert.equal(on.live.meta.status, 'partial');
  assert.deepEqual(on.counts, [2, 33]);
  assert.equal(on.charged, A.creditCost('live_quote'));
  assert.equal(on.charged, 35);

  const bad = mockFetch(() => new Response('{}', { status: 503 }));
  const failed = await routeFlow({ settingOn: true, fetchImpl: bad });
  assert.equal(failed.live.meta.status, 'fallback');
  assert.deepEqual(failed.refunds, [33]);
  assert.equal(failed.charged, 2);
  // the up-front 2 are still reserved (a full route failure would refund them too)
  assert.equal(S.hasAiReservation(failed.request), true);
});

test('route + editor wiring: server gate, editor-only panel, button hint, Profile toggle', () => {
  const route = src('app/api/ai-quote/route.ts');
  assert.match(route, /maybeRunLiveMaterialsQuote\(/);
  assert.match(route, /settingEnabled: \(ownerId\) => loadLiveMaterialPricesEnabled\(ownerId\)/);
  assert.match(route, /reserveAiAllowance\(request, ownerId, 'live_quote', LIVE_QUOTE_CREDITS\.searchExtra\)/);
  assert.match(route, /refundAiAllowanceFeature\(request, 'live_quote'\)/);
  assert.match(route, /LIVE_QUOTE_LIMITS\.dailyCapCost - 1/);
  const page = src('app/page.tsx');
  assert.ok(page.includes(": '💰 AI Price Quote (Online Data)'}"), 'button label unchanged');
  assert.match(page, /\{liveMaterialPricesEnabled\(profile\) && <LivePricesButtonHint \/>\}/);
  assert.match(page, /<LiveMaterialPricesSetting\n\s*checked=\{liveMaterialPricesEnabled\(profile\)\}/);
  const comp = src('components/LiveMaterialPricesSetting.tsx');
  assert.match(comp, /data-testid="ai-quote-live-hint"/);
  assert.match(comp, /\{LIVE_PRICES_BUTTON_HINT\}/);
  assert.match(comp, /data-testid="live-material-prices-toggle"/);
  assert.match(comp, /\{LIVE_PRICES_SETTING_HELP\}/);
  assert.match(page, /liveMaterialPricesEnabled: false,/);
  assert.match(page, /liveMaterials:\s*\n\s*liveMaterialPricesEnabled\(profile\) &&/);
  // normalizeBreakdownMaterial keeps the source fields
  assert.match(page, /total,\n\s*\/\/ Keep live price source[^\n]*\n\s*\.\.\.pickMaterialSourceFields\(m\),/);
  // the live panel is only in the editor line list (not the client renderers)
  const clientFn = page.slice(page.indexOf('const renderClientItemBreakdown'), page.indexOf('const renderDocumentTotals'));
  assert.ok(clientFn.length > 100);
  assert.doesNotMatch(clientFn, /LiveMaterialsBreakdown|store|url/);
});

test('customer surfaces never show store names or links', () => {
  const item = {
    description: 'Paint walls',
    qty: 800,
    unit: 'SF',
    price: 2.81,
    total: 2248.57,
    materialsList: [
      { description: 'Interior latex paint', qty: 5, unit: 'gallon', unitPrice: 38.98, total: 194.9, priceSource: 'live', store: 'Home Depot', url: HD, productName: 'Behr Premium Plus' },
    ],
    laborBreakdown: { description: 'Labor', hours: 14.5, rate: 129.39, total: 1876.15 },
    liveMaterials: { status: 'live' },
  };
  const fixture = {
    company: 'Co',
    invoiceNumber: 'EST-1',
    jobName: 'Job',
    date: '2026-12-11',
    items: [item],
    subtotalBeforeDiscount: 2248.57,
    discountAmount: 0,
    discountDescription: '',
    taxAmount: 0,
    grandTotal: 2248.57,
    breakdownSettings: { showMaterialBreakdownOnEstimate: true, showLaborBreakdownOnEstimate: true, showCostBreakdownOnEstimate: true },
  };
  for (const surface of ['customer', 'pdf', 'email']) {
    const html = CD.renderClientEstimateSurfaceHtml(surface, fixture, { showClientEstimateDisplay: true, showDiscountOnEstimate: true });
    assert.ok(html.includes('Interior latex paint'), `${surface} shows the item`);
    assert.doesNotMatch(html, /Home Depot|Lowe|homedepot|lowes\.com|Behr/i, surface);
  }
  // the email payload whitelist drops source fields
  const page = src('app/page.tsx');
  const emailMap = page.slice(page.indexOf('materialsList: Array.isArray(it?.materialsList)'), page.indexOf('materialBreakdown: it?.materialBreakdown?.description'));
  assert.doesNotMatch(emailMap, /store|url|priceSource/);
});

test('source fields: sanitized, carried for unchanged rows, dropped for edited rows', () => {
  assert.deepEqual(SH.pickMaterialSourceFields({ priceSource: 'live', url: 'https://evil.example/p', store: 'Home Depot' }), { priceSource: 'builtin' });
  const live = { description: 'Paint', unitPrice: 38.98, priceSource: 'live', url: HD, store: 'x', checkedAt: '2026-12-11T21:30:00Z' };
  assert.equal(SH.pickMaterialSourceFields(live).store, 'Home Depot', 'store comes from the URL host');
  const [same, edited] = SH.carryMaterialSources([live, live], [
    { description: 'Paint', unitPrice: 38.98 },
    { description: 'Paint', unitPrice: 30 },
  ]);
  assert.equal(same.priceSource, 'live');
  assert.equal(edited.priceSource, undefined);
  assert.equal(SH.formatCheckedDate('2026-12-12T03:00:00Z'), 'Dec 11, 2026');
});
