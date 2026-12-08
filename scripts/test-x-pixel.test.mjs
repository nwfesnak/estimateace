// Run: node --test scripts/test-x-pixel.test.mjs
// X Pixel: built-in defaults, env overrides, kill switch, once-only / web-only
// guards, no PII, and wiring at the trial and promo conversion sites.
// Nothing talks to X: twq is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const X = await jiti.import(path.join(root, 'lib/x-pixel.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const UID = '3f6c2a1e-1111-4222-8333-944455556666';
const ON = {}; // unset env → built-in defaults
const EMAIL = 'owner@example.com';
const PHONE = '+15551231234';
const NAME = 'Fernando Hernandez';
const COMPANY = 'BioimportUSA';

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    map: m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

function fakeWindow({ native = false, capacitor = false, ua = 'Mozilla/5.0', twq = true, loaded = true, storage } = {}) {
  // loaded: uwt.js has run, so the stub has been replaced and twq.exe exists.
  const events = [];
  return {
    events,
    twq: twq
      ? Object.assign((...args) => events.push(args), loaded ? { exe: async () => {} } : {})
      : undefined,
    localStorage: storage || memStorage(),
    document: { documentElement: { classList: { contains: (c) => native && c === 'native-app' } } },
    navigator: { userAgent: ua },
    Capacitor: capacitor ? { isNativePlatform: () => true } : undefined,
  };
}

test('config: defaults are the public Events Manager IDs when env vars are unset', () => {
  const c = X.readXPixelConfig({});
  assert.equal(c.pixelId, 'rl081');
  assert.equal(c.trialEventId, 'tw-rl081-rl0r3');
  assert.equal(c.promoEventId, 'tw-rl081-rl0r5');
  assert.equal(c.disabled, false);
  assert.equal(X.DEFAULT_X_PIXEL_ID, 'rl081');
  assert.equal(X.DEFAULT_X_EVENT_TRIAL_SIGNUP, 'tw-rl081-rl0r3');
  assert.equal(X.DEFAULT_X_EVENT_PROMO_CLAIM, 'tw-rl081-rl0r5');
});

test('config: env vars override defaults; empty event ids are no-ops for that event only', () => {
  const over = X.readXPixelConfig({
    NEXT_PUBLIC_X_PIXEL_ID: 'abc99',
    NEXT_PUBLIC_X_EVENT_TRIAL_SIGNUP: 'tw-abc99-trial',
    NEXT_PUBLIC_X_EVENT_PROMO_CLAIM: 'tw-abc99-promo',
  });
  assert.equal(over.pixelId, 'abc99');
  assert.equal(over.trialEventId, 'tw-abc99-trial');
  assert.equal(over.promoEventId, 'tw-abc99-promo');

  const emptyEvent = X.readXPixelConfig({ NEXT_PUBLIC_X_EVENT_TRIAL_SIGNUP: '' });
  assert.equal(emptyEvent.pixelId, 'rl081', 'base tag still uses the default pixel');
  assert.equal(emptyEvent.trialEventId, '');
  assert.equal(emptyEvent.promoEventId, 'tw-rl081-rl0r5');
});

test('config: kill switch DISABLED=1 or an empty pixel id turns the pixel off', () => {
  for (const env of [
    { NEXT_PUBLIC_X_PIXEL_DISABLED: '1' },
    { NEXT_PUBLIC_X_PIXEL_DISABLED: 'true' },
    { NEXT_PUBLIC_X_PIXEL_DISABLED: 'YES' },
    { NEXT_PUBLIC_X_PIXEL_ID: '' },
    { NEXT_PUBLIC_X_PIXEL_ID: '   ', NEXT_PUBLIC_X_PIXEL_DISABLED: '0' },
    { NEXT_PUBLIC_X_PIXEL_DISABLED: '1', NEXT_PUBLIC_X_PIXEL_ID: 'rl081' },
  ]) {
    const c = X.readXPixelConfig(env);
    assert.equal(c.pixelId, '', JSON.stringify(env));
  }
});

test('pixel: defaults fire a single trial event and a single promo event with no PII', () => {
  const win = fakeWindow();
  assert.equal(X.trackXTrialSignup(UID, win, ON), true);
  assert.equal(X.trackXPromoClaim(UID, win, ON), true);
  assert.equal(win.events.length, 2);
  assert.deepEqual(win.events.map((e) => e.slice(0, 2)), [
    ['event', 'tw-rl081-rl0r3'],
    ['event', 'tw-rl081-rl0r5'],
  ]);
  for (const e of win.events) {
    assert.deepEqual(Object.keys(e[2]), ['conversion_id']);
    assert.ok(typeof e[2].conversion_id === 'string' && e[2].conversion_id.length >= 8);
  }
  assert.notEqual(win.events[0][2].conversion_id, win.events[1][2].conversion_id);
  // reload / re-render / billing poll: no double count
  assert.equal(X.trackXTrialSignup(UID, win, ON), false);
  assert.equal(X.trackXPromoClaim(UID, win, ON), false);
  assert.equal(X.flushPendingXConversions(win, ON), 0);
  assert.equal(win.events.length, 2);

  const payload = JSON.stringify(win.events);
  for (const pii of [UID, EMAIL, PHONE, NAME, COMPANY, 'email_address', 'phone_number']) {
    assert.equal(payload.includes(pii), false, `payload leaked ${pii}`);
  }
  assert.equal(win.localStorage.getItem(`${X.X_TRIAL_PIXEL_MARKER_PREFIX}${UID}`) != null, true);
  assert.equal(win.localStorage.getItem(`${X.X_PROMO_PIXEL_MARKER_PREFIX}${UID}`) != null, true);
});

test('pixel: conversion recorded before uwt.js loads is kept pending and sent once the library is ready', () => {
  const storage = memStorage();
  const stubOnly = fakeWindow({ loaded: false, storage });
  assert.equal(X.trackXTrialSignup(UID, stubOnly, ON), false);
  assert.equal(stubOnly.events.length, 0, 'never handed to the base-tag stub queue');
  const pending = JSON.parse(storage.getItem(X.X_PENDING_PIXEL_KEY));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'trial');
  assert.equal(JSON.stringify(pending).includes(UID), false, 'pending list holds no account id');

  // Same document, library loads: flush sends it with the stored conversion_id.
  stubOnly.twq.exe = async () => {};
  assert.equal(X.flushPendingXConversions(stubOnly, ON), 1);
  assert.deepEqual(stubOnly.events, [['event', 'tw-rl081-rl0r3', { conversion_id: pending[0].conversionId }]]);
  assert.equal(X.flushPendingXConversions(stubOnly, ON), 0);
});

test('pixel: missing twq still records the conversion as pending (sent later), no marker loss', () => {
  const storage = memStorage();
  const noTwq = fakeWindow({ twq: false, storage });
  assert.equal(X.trackXPromoClaim(UID, noTwq, ON), false);
  assert.equal(JSON.parse(storage.getItem(X.X_PENDING_PIXEL_KEY)).length, 1);
});

test('pixel: deferred promo claim (before /trial hard redirect) is sent only after the next full page load', async () => {
  const storage = memStorage();
  const page1 = Object.assign(fakeWindow({ storage }));
  assert.equal(X.trackXPromoClaim(UID, page1, ON, { deferUntilNextPage: true }), false);
  assert.equal(page1.events.length, 0);
  assert.equal(X.flushPendingXConversions(page1, ON), 0, 'same page: stays pending');

  // Next full page load in the same tab, same localStorage / sessionStorage.
  X.__resetXPixelDocSeqForTests();
  const X2 = X;
  const page2 = Object.assign(fakeWindow({ storage }));
  assert.equal(X2.flushPendingXConversions(page2, ON), 1);
  assert.deepEqual(page2.events.map((e) => e.slice(0, 2)), [['event', 'tw-rl081-rl0r5']]);
  assert.ok(page2.events[0][2].conversion_id);
  // Reload of the landing page: nothing left to send; re-recording is blocked by the marker.
  assert.equal(X2.flushPendingXConversions(page2, ON), 0);
  assert.equal(X2.trackXPromoClaim(UID, page2, ON), false);
  assert.equal(page2.events.length, 1);
});

test('pixel: kill switch means no events and nothing pending; empty event id is a no-op', () => {
  const disabledWin = fakeWindow();
  assert.equal(X.canTrackXPixel(disabledWin, { NEXT_PUBLIC_X_PIXEL_DISABLED: '1' }), false);
  assert.equal(X.trackXTrialSignup(UID, disabledWin, { NEXT_PUBLIC_X_PIXEL_DISABLED: '1' }), false);
  assert.equal(X.trackXPromoClaim(UID, disabledWin, { NEXT_PUBLIC_X_PIXEL_ID: '' }), false);
  assert.equal(disabledWin.events.length, 0);
  assert.equal(disabledWin.localStorage.getItem(`${X.X_TRIAL_PIXEL_MARKER_PREFIX}${UID}`), null);


  const win = fakeWindow();
  assert.equal(X.trackXTrialSignup(UID, win, { NEXT_PUBLIC_X_EVENT_TRIAL_SIGNUP: '' }), false);
  assert.equal(X.trackXPromoClaim(UID, win, { NEXT_PUBLIC_X_EVENT_PROMO_CLAIM: '' }), false);
  assert.equal(win.events.length, 0);
});

test('pixel: never fires on the server or in the native app', () => {
  assert.equal(X.trackXTrialSignup(UID, null, ON), false);
  assert.equal(X.canTrackXPixel(null, ON), false);
  for (const opts of [{ native: true }, { capacitor: true }, { ua: 'Mozilla/5.0 EstimateAceApp/1.0' }]) {
    const win = fakeWindow(opts);
    assert.equal(X.trackXTrialSignup(UID, win, ON), false, JSON.stringify(opts));
    assert.equal(X.trackXPromoClaim(UID, win, ON), false, JSON.stringify(opts));
    assert.equal(win.events.length, 0);
  }
  assert.equal(X.trackXTrialSignup('', fakeWindow(), ON), false);
});

test('wiring: promo event sits next to Meta at both 6mo conversion sites', () => {
  const trial = src('app/trial/page.tsx');
  assert.match(
    trial,
    /if \(cappedOffer && trialStarted\) \{\n\s+trackSignupConversion\(data\.session\.user\.id, '6mo'\);\n\s+trackXPromoClaim\(data\.session\.user\.id, undefined, undefined, \{\n\s+deferUntilNextPage: true,\n\s+\}\);/
  );
  assert.equal((trial.match(/trackXPromoClaim\(/g) || []).length, 1);
  assert.equal((trial.match(/trackXTrialSignup\(/g) || []).length, 0);

  const page = src('app/page.tsx');
  assert.match(
    page,
    /if \(data\.signupConversion === '6mo'\) \{\n\s+trackSignupConversion\(user\.id, '6mo'\);\n\s+trackXPromoClaim\(user\.id\);/
  );
});

test('wiring: trial event fires on card-required Checkout return, not on existing-subscriber checkout', () => {
  const page = src('app/page.tsx');
  assert.match(page, /const trialSignup = params\.get\('trial_signup'\) === '1';/);
  assert.match(page, /url\.searchParams\.delete\('trial_signup'\);/);
  assert.match(
    page,
    /if \(trialSignup && user\?\.id\) \{\n\s+trackXTrialSignup\(user\.id\);/
  );
  assert.equal((page.match(/trackXTrialSignup\(/g) || []).length, 1);

  const checkout = src('app/api/billing/checkout/route.ts');
  assert.equal(
    (checkout.match(/success_url: `\$\{appUrl\}\/\?billing=success\$\{cardTrialEligible \? '&trial_signup=1' : ''\}`/g) || []).length,
    2
  );
});

test('layout: official uwt.js base tag as inline <script> in <head>, native-app guard, kill switch, pending flush', () => {
  const layout = src('app/layout.tsx');
  assert.doesNotMatch(layout, /strategy="afterInteractive"/);
  const head = layout.slice(layout.indexOf('<head>'), layout.indexOf('</head>'));
  assert.match(head, /id="x-pixel"/);
  assert.match(layout, /<XPixelPendingFlush \/>/);
  assert.match(layout, /id="x-pixel"/);
  assert.match(layout, /static\.ads-twitter\.com\/uwt\.js/);
  assert.match(layout, /twq\('config',\$\{JSON\.stringify\(X_PIXEL_ID\)\}\)/);
  assert.match(
    layout,
    /if\(!document\.documentElement\.classList\.contains\('native-app'\)\)\{!function\(e,t,n,s,u,a\)\{e\.twq/
  );
  assert.match(layout, /\{X_PIXEL_ID \? \(/);
  assert.match(layout, /readXPixelConfig\(\)/);
  // Official snippet shape
  assert.match(layout, /s\.version='1\.1',s\.queue=\[\]/);
});

test('CSP allows the X pixel hosts for script, img, and connect', () => {
  const cfg = src('next.config.mjs');
  for (const host of ['https://static.ads-twitter.com', 'https://analytics.twitter.com', 'https://t.co']) {
    assert.match(cfg, new RegExp(`script-src[^;]*${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(cfg, new RegExp(`img-src[^;]*${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(cfg, new RegExp(`connect-src[^;]*${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
});

test('env docs describe defaults, overrides, and the kill switch', () => {
  const env = src('.env.example');
  assert.match(env, /NEXT_PUBLIC_X_PIXEL_ID=/);
  assert.match(env, /NEXT_PUBLIC_X_EVENT_TRIAL_SIGNUP=/);
  assert.match(env, /NEXT_PUBLIC_X_EVENT_PROMO_CLAIM=/);
  assert.match(env, /NEXT_PUBLIC_X_PIXEL_DISABLED=/);
  assert.match(env, /rl081/);
  assert.match(env, /tw-rl081-rl0r3/);
  assert.match(env, /tw-rl081-rl0r5/);
  assert.match(env, /Kill switch/);
});

test('privacy policy discloses the X Pixel: no PII, off in apps, opt-out', () => {
  const p = src('app/privacy/page.tsx');
  assert.match(p, /5D\. Advertising cookies on our website \(X Pixel\)/);
  assert.match(p, /X Corp\./);
  assert.match(p, /We do not\s+send X your email address, name, phone number/);
  assert.match(p, /the X Pixel is turned off inside the EstimateAce\s+iPhone and Android apps/);
  assert.match(p, /https:\/\/x\.com\/privacy/);
  assert.match(p, /static\.ads-twitter\.com/);
  assert.match(p, /Last updated: December 5, 2026/);
});

test('native shell keeps the X pixel off (same ATT reason as Meta)', () => {
  assert.match(src('capacitor.config.ts'), /Meta and X pixels are not loaded/);
});
