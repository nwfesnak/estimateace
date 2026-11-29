// Run: npm run test:signup-attribution — 6-month signup tracking: UTM parsing/sanitizing,
// persistence (browser + server) and the Meta Pixel once-only / web-only guard.
// Nothing touches Supabase or Meta: the admin client and fbq are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const A = await jiti.import(path.join(root, 'lib/signup-attribution.ts'));
const P = await jiti.import(path.join(root, 'lib/meta-pixel.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const UID = '3f6c2a1e-1111-4222-8333-944455556666';

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    map: m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

// ---------- parsing / sanitizing ----------

test('parseAttribution reads utm_source/medium/campaign/content + fbclid from a URL', () => {
  const q = new URLSearchParams(
    'promo=6mo&utm_source=facebook&utm_medium=paid_social&utm_campaign=6mo-free%20Nov&utm_content=ad_2&fbclid=IwAR1abc-DEF_9&email=x@y.com'
  );
  assert.deepEqual(A.parseAttribution(q), {
    utm_source: 'facebook',
    utm_medium: 'paid_social',
    utm_campaign: '6mo-free Nov',
    utm_content: 'ad_2',
    fbclid: 'IwAR1abc-DEF_9',
  });
});

test('parseAttribution ignores unknown keys and returns null when nothing is tracked', () => {
  assert.equal(A.parseAttribution(new URLSearchParams('promo=6mo&plan=monthly&email=a@b.co')), null);
  assert.equal(A.parseAttribution(null), null);
  assert.equal(A.parseAttribution({ utm_source: '   ' }), null);
  assert.equal(A.parseAttribution({ utm_source: { nested: 1 } }), null);
});

test('sanitize strips markup, quotes, control chars and emoji, and collapses spaces', () => {
  assert.equal(A.sanitizeAttributionValue('<script>alert("x")</script>'), 'scriptalert(x)/script');
  assert.equal(A.sanitizeAttributionValue("fb'; drop table x;--"), 'fb drop table x--');
  assert.equal(A.sanitizeAttributionValue('a\u0000b\nc\t\td 🚀'), 'ab c d');
  assert.equal(A.sanitizeAttributionValue('ig|story:v2 (blue)/100%'), 'ig|story:v2 (blue)/100%');
  assert.equal(A.sanitizeAttributionValue(null), null);
  assert.equal(A.sanitizeAttributionValue(['x']), null);
});

test('values are length-capped per key', () => {
  const long = 'x'.repeat(5000);
  const a = A.parseAttribution({ utm_source: long, utm_campaign: long, fbclid: long });
  assert.equal(a.utm_source.length, 100);
  assert.equal(a.utm_campaign.length, 150);
  assert.equal(a.fbclid.length, 255);
});

test('attributionFromMetadata re-sanitizes user_metadata.attribution (user-editable)', () => {
  const user = { user_metadata: { attribution: { utm_source: '<b>fb</b>', utm_content: 'y'.repeat(400), evil: 'z' } } };
  const a = A.attributionFromMetadata(user);
  assert.deepEqual(Object.keys(a).sort(), ['utm_content', 'utm_source']);
  assert.equal(a.utm_source, 'bfb/b');
  assert.equal(a.utm_content.length, 150);
  assert.equal(A.attributionFromMetadata({ user_metadata: { attribution: 'utm_source=fb' } }), null);
  assert.equal(A.attributionFromMetadata(null), null);
});

test('promo label normalizes to 6mo / 2mo / standard', () => {
  assert.equal(A.attributionPromoLabel('6MO'), '6mo');
  assert.equal(A.attributionPromoLabel('180'), '6mo');
  assert.equal(A.attributionPromoLabel('2months'), '2mo');
  assert.equal(A.attributionPromoLabel('3mo'), 'standard');
  assert.equal(A.attributionPromoLabel(''), 'standard');
});

// ---------- browser persistence ----------

test('captureAttribution saves the click to storage and survives a later visit without params', () => {
  const s = memStorage();
  const now = 1_800_000_000_000;
  const first = A.captureAttribution(new URLSearchParams('utm_source=facebook&utm_campaign=6mo'), s, now);
  assert.deepEqual(first, { utm_source: 'facebook', utm_campaign: '6mo' });
  // e.g. the email-confirmation link reopens the app with no utm params
  const later = A.captureAttribution(new URLSearchParams('promo=6mo'), s, now + 60_000);
  assert.deepEqual(later, first);
  assert.deepEqual(A.loadStoredAttribution(s, now + 60_000), first);
});

test('first touch wins while fresh; expired or corrupt entries are dropped', () => {
  const now = 1_800_000_000_000;
  const s = memStorage();
  A.captureAttribution({ utm_source: 'facebook' }, s, now);
  assert.equal(A.captureAttribution({ utm_source: 'instagram' }, s, now + 1000).utm_source, 'facebook');
  const expired = now + A.ATTRIBUTION_TTL_MS + 1;
  assert.equal(A.loadStoredAttribution(s, expired), null);
  assert.equal(s.getItem(A.ATTRIBUTION_STORAGE_KEY), null);
  assert.equal(A.captureAttribution({ utm_source: 'instagram' }, s, expired).utm_source, 'instagram');

  const bad = memStorage({ [A.ATTRIBUTION_STORAGE_KEY]: '{not json' });
  assert.equal(A.loadStoredAttribution(bad, now), null);
  assert.equal(bad.getItem(A.ATTRIBUTION_STORAGE_KEY), null);

  const tampered = memStorage({
    [A.ATTRIBUTION_STORAGE_KEY]: JSON.stringify({ a: { utm_source: '"><img src=x>' }, at: now }),
  });
  assert.deepEqual(A.loadStoredAttribution(tampered, now), { utm_source: 'img srcx' });
});

test('capture works with no storage (SSR / blocked storage) and never throws', () => {
  assert.deepEqual(A.captureAttribution({ utm_source: 'fb' }, null), { utm_source: 'fb' });
  const throwing = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  assert.deepEqual(A.captureAttribution({ utm_source: 'fb' }, throwing), { utm_source: 'fb' });
});

// ---------- server persistence ----------

function fakeAdmin({ error = null, throws = false } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      return {
        upsert(row, opts) {
          if (throws) throw new Error('network');
          calls.push({ table, row, opts });
          return Promise.resolve({ error });
        },
      };
    },
  };
}

test('persistSignupAttribution stores one sanitized row per account, first write wins', async () => {
  const admin = fakeAdmin();
  const ok = await A.persistSignupAttribution(
    admin,
    UID,
    { utm_source: 'facebook', utm_campaign: 'c'.repeat(999), utm_content: 'ad<1>', junk: 'x' },
    '6mo'
  );
  assert.equal(ok, true);
  assert.equal(admin.calls.length, 1);
  const { table, row, opts } = admin.calls[0];
  assert.equal(table, 'signup_attributions');
  assert.deepEqual(opts, { onConflict: 'user_id', ignoreDuplicates: true });
  assert.equal(row.user_id, UID);
  assert.equal(row.promo, '6mo');
  assert.equal(row.utm_source, 'facebook');
  assert.equal(row.utm_campaign.length, 150);
  assert.equal(row.utm_content, 'ad1');
  assert.equal(row.utm_medium, null);
  assert.equal(row.fbclid, null);
  assert.ok(!('junk' in row));
});

test('persistSignupAttribution skips empty input / bad ids and never throws (migration not applied)', async () => {
  const admin = fakeAdmin();
  assert.equal(await A.persistSignupAttribution(admin, UID, null, '6mo'), false);
  assert.equal(await A.persistSignupAttribution(admin, UID, { utm_source: '<>' }, '6mo'), false);
  assert.equal(await A.persistSignupAttribution(admin, 'not-a-uuid', { utm_source: 'fb' }), false);
  assert.equal(await A.persistSignupAttribution(null, UID, { utm_source: 'fb' }), false);
  assert.equal(admin.calls.length, 0);

  const warn = console.warn;
  const logged = [];
  console.warn = (...args) => logged.push(args.join(' '));
  try {
    const missing = fakeAdmin({ error: { code: '42P01', message: 'relation "signup_attributions" does not exist' } });
    assert.equal(await A.persistSignupAttribution(missing, UID, { utm_source: 'secret-campaign' }, '6mo'), false);
    assert.equal(await A.persistSignupAttribution(fakeAdmin({ throws: true }), UID, { utm_source: 'fb' }), false);
  } finally {
    console.warn = warn;
  }
  assert.equal(logged.length, 2);
  assert.ok(logged.every((l) => !l.includes('secret-campaign') && !l.includes(UID)), 'no values or ids in logs');
});

test('migration: service-role-only table with nullable capped columns, cascade delete', () => {
  const sql = src('supabase/signup-attributions-2026-11.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.signup_attributions/);
  assert.match(sql, /user_id UUID PRIMARY KEY REFERENCES auth\.users\(id\) ON DELETE CASCADE/);
  for (const [col, max] of Object.entries(A.ATTRIBUTION_MAX_LENGTH)) {
    assert.match(sql, new RegExp(`${col} TEXT CHECK \\(${col} IS NULL OR char_length\\(${col}\\) <= ${max}\\)`));
  }
  assert.match(sql, /ALTER TABLE public\.signup_attributions ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /REVOKE ALL ON public\.signup_attributions FROM anon, authenticated;/);
  assert.doesNotMatch(sql, /CREATE POLICY/i);
  assert.match(sql, /NOT APPLIED/);
});

test('signup flow wiring: /trial captures + sends attribution; server stores it for new accounts only', () => {
  const trial = src('app/trial/page.tsx');
  assert.match(trial, /captureAttribution\(searchParams\)/);
  assert.match(trial, /preferred_plan: plan,\n\s+promo: promo \|\| '',\n\s+\.\.\.\(attribution \? \{ attribution \} : \{\}\)/);
  assert.match(trial, /trialDays,\n\s+\.\.\.\(attribution \? \{ attribution \} : \{\}\)/);

  const start = src('app/api/billing/start-trial/route.ts');
  assert.match(start, /if \(firstCreation\) \{\n\s+await persistSignupAttribution\(\n\s+admin,\n\s+user\.id,\n\s+body\.attribution \?\? attributionFromMetadata\(user\)/);

  const status = src('app/api/billing/status/route.ts');
  assert.match(status, /if \(!data && \(user\.app_metadata[^\n]*is_crew !== true\) \{\n\s+const attribution = attributionFromMetadata\(user\);/);
  assert.match(status, /persistSignupAttribution\(admin, userId, attribution, promo\)/);
});

test('account deletion removes signup_attributions rows', async () => {
  const purge = await jiti.import(path.join(root, 'lib/account-purge.ts'));
  assert.ok(purge.ACCOUNT_DATA_TABLES.some((t) => t.table === 'signup_attributions' && t.column === 'user_id'));
});

// ---------- Meta Pixel guard ----------

function fakeWindow({ native = false, capacitor = false, ua = 'Mozilla/5.0', fbq = true, storage } = {}) {
  const events = [];
  return {
    events,
    fbq: fbq ? (...args) => events.push(args) : undefined,
    localStorage: storage || memStorage(),
    document: { documentElement: { classList: { contains: (c) => native && c === 'native-app' } } },
    navigator: { userAgent: ua },
    Capacitor: capacitor ? { isNativePlatform: () => true } : undefined,
  };
}

test('pixel: fires CompleteRegistration + Lead once per account on the website', () => {
  const win = fakeWindow();
  assert.equal(P.trackSignupConversion(UID, '6mo', win), true);
  assert.deepEqual(
    win.events.map((e) => [e[0], e[1]]),
    [
      ['track', 'CompleteRegistration'],
      ['track', 'Lead'],
    ]
  );
  // reload / ?trial=started landing / billing poll: no double count
  assert.equal(P.trackSignupConversion(UID, '6mo', win), false);
  assert.equal(win.events.length, 2);
  // no personal data or account id sent to Meta
  assert.ok(!JSON.stringify(win.events).includes(UID));
  assert.equal(win.events[0][2].content_name, '6-month free trial');
});

test('pixel: never fires on the server, in the native app, or without fbq', () => {
  assert.equal(P.trackSignupConversion(UID, '6mo', null), false);
  assert.equal(P.canTrackPixel(null), false);
  for (const opts of [{ native: true }, { capacitor: true }, { ua: 'Mozilla/5.0 EstimateAceApp/1.0' }]) {
    const win = fakeWindow(opts);
    assert.equal(P.trackSignupConversion(UID, '6mo', win), false, JSON.stringify(opts));
    assert.equal(win.events.length, 0);
  }
  const noPixel = fakeWindow({ fbq: false });
  assert.equal(P.trackSignupConversion(UID, '6mo', noPixel), false);
  // not marked as sent, so it can still fire if the pixel loads later
  assert.equal(noPixel.localStorage.getItem(`${P.SIGNUP_PIXEL_MARKER_PREFIX}${UID}`), null);
  assert.equal(P.trackSignupConversion('', '6mo', fakeWindow()), false);
});

test('pixel: fired only after a successful 6-month signup (trial page + email-confirm path)', () => {
  const trial = src('app/trial/page.tsx');
  assert.match(trial, /trialStarted = trialRes\.ok;/);
  assert.match(trial, /if \(cappedOffer && trialStarted\) \{\n\s+trackSignupConversion\(data\.session\.user\.id, '6mo'\);/);
  assert.equal((trial.match(/trackSignupConversion\(/g) || []).length, 1);

  const status = src('app/api/billing/status/route.ts');
  assert.match(status, /if \(promoDays != null && freeOffer\) signupConversion = freeOffer;/);
  const page = src('app/page.tsx');
  assert.match(page, /if \(data\.signupConversion === '6mo'\) \{\n\s+trackSignupConversion\(user\.id, '6mo'\);/);
  assert.match(src('lib/meta-pixel.ts'), /META_PIXEL_ID = '3714943865320390'/);
});

// ---------- marketing page UTM forwarding ----------

function runLandingScript(search) {
  const html = src('website/6-months-free.html');
  const m = html.match(/<script id="utm-forward">([\s\S]*?)<\/script>/);
  assert.ok(m, 'utm-forward script present');
  const links = [
    'https://app.estimateace.com/trial?promo=6mo&plan=monthly',
    'https://app.estimateace.com/trial?promo=6mo&plan=monthly&utm_source=keep',
    'marketing-landing.html',
  ].map((href) => ({ href, getAttribute: () => href, setAttribute(_, v) { this.href = v; this.getAttribute = () => v; } }));
  const ctx = {
    URL,
    URLSearchParams,
    window: { location: { search } },
    document: {
      querySelectorAll: (sel) => {
        assert.equal(sel, 'a[href^="https://app.estimateace.com/trial"]');
        return links.filter((l) => l.href.startsWith('https://app.estimateace.com/trial'));
      },
    },
  };
  vm.runInNewContext(m[1], ctx);
  return { links, ctx };
}

test('6-months-free.html forwards sanitized UTMs + fbclid to every /trial link', () => {
  const { links, ctx } = runLandingScript(
    '?utm_source=facebook&utm_medium=paid_social&utm_campaign=6mo%20free&utm_content=%3Cb%3Ead2&fbclid=IwAR9&email=a%40b.co'
  );
  const u = new URL(links[0].href);
  assert.equal(u.searchParams.get('promo'), '6mo');
  assert.equal(u.searchParams.get('utm_source'), 'facebook');
  assert.equal(u.searchParams.get('utm_medium'), 'paid_social');
  assert.equal(u.searchParams.get('utm_campaign'), '6mo free');
  assert.equal(u.searchParams.get('utm_content'), 'bad2');
  assert.equal(u.searchParams.get('fbclid'), 'IwAR9');
  assert.equal(u.searchParams.get('email'), null, 'only the allow-listed params are forwarded');
  assert.equal(new URL(links[1].href).searchParams.get('utm_source'), 'keep', 'existing values are not overwritten');
  assert.equal(links[2].href, 'marketing-landing.html');
  assert.equal(typeof ctx.window.eaForwardUtms, 'function');
});

test('6-months-free.html leaves links alone without UTMs and re-forwards after the "offer full" rewrite', () => {
  const { links } = runLandingScript('');
  assert.equal(links[0].href, 'https://app.estimateace.com/trial?promo=6mo&plan=monthly');
  const html = src('website/6-months-free.html');
  assert.match(html, /link\.setAttribute\('href', 'https:\/\/app\.estimateace\.com\/trial\?plan=monthly'\);\n\s+\}\);\n\s+if \(window\.eaForwardUtms\) window\.eaForwardUtms\(\);/);
  assert.match(html, /fbq\('init', '3714943865320390'\)/);
});
