// Run: npm run test:welcome — signup welcome email + SMS. Providers are mocked; nothing is sent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, mocks = {}) {
  const full = path.join(root, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      for (const c of [path.join(root, target + '.ts'), path.join(root, target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', transpiled)(localRequire, mod, mod.exports);
  return mod.exports;
}

/** Build the module under test with fresh mocks. */
function setup({ optIn = null, smsOk = true, emailOk = true, denyQuota = {} } = {}) {
  const calls = { email: [], sms: [], optInChecks: [], quota: [] };
  const mocks = {
    '@/lib/notifications': {
      formatPhoneE164: (p) => {
        const d = String(p).replace(/\D/g, '');
        if (d.length === 10) return `+1${d}`;
        if (d.length === 11 && d.startsWith('1')) return `+${d}`;
        return null;
      },
      sendEmailNotification: async (to, subject, text, opts) => {
        calls.email.push({ to, subject, text, opts });
        return emailOk ? { ok: true, id: 'e1' } : { ok: false, error: 'resend down' };
      },
      sendSmsNotification: async (phone, body, opts) => {
        calls.sms.push({ phone, body, opts });
        return smsOk ? { ok: true, sid: 'SM1' } : { ok: false, error: 'twilio down' };
      },
    },
    '@/lib/sms-opt-in-store': {
      getSmsOptIn: async (p) => {
        calls.optInChecks.push(p);
        return optIn;
      },
    },
    '@/lib/rate-limit': {
      reserveSendQuota: async (id, kind, n) => {
        calls.quota.push({ id, kind, n });
        return denyQuota[kind] ? { denied: true } : null;
      },
    },
  };
  return { W: loadTsModule('lib/welcome-onboarding.ts', mocks), calls, mocks };
}

/** Fake Supabase admin that supports the atomic claim used by claimSubscriptionMarker. */
function fakeAdmin({ rowExists = true, sentAt = null } = {}) {
  const state = { sentAt };
  const admin = {
    from(table) {
      assert.equal(table, 'subscriptions');
      return {
        update(patch) {
          return {
            eq: () => ({
              is: () => ({
                select: async () => {
                  if (!rowExists) return { data: [], error: null };
                  if (state.sentAt) return { data: [], error: null };
                  state.sentAt = Object.values(patch)[0];
                  return { data: [{ user_id: 'u1' }], error: null };
                },
              }),
            }),
          };
        },
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rowExists ? { user_id: 'u1' } : null, error: null }) }) }),
      };
    },
  };
  return { admin, state };
}

const { W: W0 } = setup();


function assertHomeScreenCopy(text, html) {
  assert.match(text, /Put EstimateAce on your home screen/);
  assert.match(html, /Put EstimateAce on your home screen/);
  assert.match(text, /iPhone \(Safari\)/);
  assert.match(text, /Share \(the square with an up arrow\)/);
  assert.match(text, /••• menu next to the address bar/);
  assert.match(text, /View More/);
  assert.match(text, /Add to Home Screen/);
  assert.match(text, /Android \(Chrome\)/);
  assert.match(text, /3-dot menu/);
  assert.match(text, /Add to Home screen/);
  assert.match(text, /Install app/);
  assert.match(text, /Install and create shortcut/);
  assert.ok(text.includes('https://app.estimateace.com'));
  assert.ok(html.includes('href="https://app.estimateace.com"'));
  assert.match(html, /<table role="presentation"/);
  assert.doesNotMatch(text + html, /Tip: on your phone, open the app/);
}

test('link target is the public YouTube channel', () => {
  assert.equal(W0.TUTORIAL_VIDEOS_URL, 'https://www.youtube.com/@EstimateAce');
  assert.equal(W0.getWelcomeVideoUrl(), W0.TUTORIAL_VIDEOS_URL);
});

test('SMS copy: Nathan\'s 3-video text, exact, STOP, ASCII, GSM-7 segment count, no street address', () => {
  const sms = W0.buildWelcomeSms();
  assert.equal(
    sms,
    'EstimateAce: Welcome! Start with 3 quick videos. Dashboard: https://youtu.be/TMFlCe29sh8 New estimate: https://youtu.be/hCRRkJeMANE Your profile: https://youtu.be/XQDxBknVDUU Reply STOP to opt out.'
  );
  assert.match(sms, /Reply STOP to opt out/);
  // plain ASCII = GSM-7 basic set; 197 chars, so it is 2 concatenated segments (153 chars each), not 1
  assert.match(sms, /^[\x20-\x7e]+$/, 'GSM-7 / ASCII only');
  assert.equal(sms.length, 197);
  const segments = sms.length <= 160 ? 1 : Math.ceil(sms.length / 153);
  assert.equal(segments, 2);
  assert.doesNotMatch(sms, /Brawley|Mooresville/i);
});

test('email copy: subject, plain text, html, link, from/reply-to, postal address', () => {
  const m = W0.buildWelcomeEmail({ name: 'Pat Smith', company: 'Pat <b>Roofing</b>' });
  assert.equal(m.subject, 'Welcome to EstimateAce: 3 videos to get you started');
  assert.match(m.text, /^Hi Pat,/);
  assertStarterVideos(m.text, m.html);
  assert.match(m.text, /Ready to start\? Log in here:\nhttps:\/\/app\.estimateace\.com/);
  assert.match(m.text, /Questions\? Just reply to this email\./);
  assert.match(m.html, /display:none[^>]*>A quick tour of the Dashboard, your first estimate, and setting up your business info\./);
  // company name is HTML-escaped
  assert.ok(!m.html.includes('<b>Roofing</b>'));
  assert.ok(m.html.includes('Pat &lt;b&gt;Roofing&lt;/b&gt;'));
  assert.equal(W0.WELCOME_FROM, 'EstimateAce <admin@estimateace.com>');
  assert.equal(W0.WELCOME_REPLY_TO, 'admin@estimateace.com');
  assert.match(m.text, /EstimateAce\n631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
  assert.match(m.html, /EstimateAce<br>631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
  assert.doesNotMatch(m.text + m.html, new RegExp(['Law', 'ton'].join(''), 'i'));
  // no name falls back to "there", never the email local part
  assert.match(W0.buildWelcomeEmail({}).text, /^Hi there,/);
  // the approved welcome copy replaced the home-screen section in the standard welcome only
  assert.doesNotMatch(m.text + m.html, /Put EstimateAce on your home screen/);
});

const PLAYLIST = 'https://www.youtube.com/playlist?list=PLYeS4MSVJuuc';
const STARTER_IDS = ['TMFlCe29sh8', 'hCRRkJeMANE', 'XQDxBknVDUU'];

/** The shared starter-videos block (Dashboard, New Estimate Part 1, Profile Part 1, playlist, in-app line). */
function assertStarterVideos(text, html) {
  assert.ok(text.includes('To help you get going, here are 3 short videos to watch in this order:'));
  let at = -1;
  for (const id of STARTER_IDS) {
    const i = text.indexOf('https://youtu.be/' + id);
    assert.ok(i > at, 'text video ' + id + ' in order');
    at = i;
    assert.ok(html.includes('href="https://youtu.be/' + id + '"'), 'html link ' + id);
  }
  assert.ok(text.includes('1. Dashboard: a tour of your home screen'));
  assert.ok(text.includes("2. New Estimate, Part 1: the top of the estimate and your client's details"));
  assert.ok(text.includes('3. Profile, Part 1: set up your business info'));
  assert.ok(text.indexOf(PLAYLIST) > at, 'playlist after the videos');
  assert.ok(html.includes('href="' + PLAYLIST + '"'));
  assert.ok(text.includes("Want to see them all? Here's the full playlist of 20 tutorials:"));
  const line = 'You can also find all the tutorials on the Video Tutorials page in the app. Tap Profile in the bottom menu, then open the Video Tutorials tab.';
  assert.ok(text.indexOf(line) > text.indexOf(PLAYLIST), 'in-app line after the playlist');
  assert.ok(html.includes(line));
  assert.doesNotMatch(text + html, /youtube\.com\/@EstimateAce/, 'no channel link in the welcome emails');
}

test('phone + email: both sent; email uses admin@ from / reply-to / idempotency key; SMS to E.164', async () => {
  const { W, calls } = setup();
  const r = await W.sendWelcomeOnboarding({
    email: 'pat@example.com',
    phone: '(704) 555-0123',
    name: 'Pat',
    idempotencyKey: 'welcome:u1',
  });
  assert.equal(r.email.ok, true);
  assert.equal(r.sms.ok, true);
  assert.equal(calls.email.length, 1);
  assert.equal(calls.email[0].to, 'pat@example.com');
  assert.equal(calls.email[0].opts.from, 'EstimateAce <admin@estimateace.com>');
  assert.equal(calls.email[0].opts.replyTo, 'admin@estimateace.com');
  assert.equal(calls.email[0].opts.idempotencyKey, 'welcome:u1');
  assert.ok(calls.email[0].opts.html.includes('https://youtu.be/TMFlCe29sh8'));
  assert.equal(calls.sms.length, 1);
  assert.equal(calls.sms[0].phone, '+17045550123');
  assert.equal(calls.sms[0].body, W.buildWelcomeSms());
  // the opt-out check is NOT bypassed
  assert.notEqual(calls.sms[0].opts?.skipOptInCheck, true);
  assert.deepEqual(calls.optInChecks, ['+17045550123']);
});

test('no phone: email only, no SMS and no consent lookup', async () => {
  const { W, calls } = setup();
  for (const phone of ['', '   ', null, undefined]) {
    const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone });
    assert.equal(r.email.ok, true);
    assert.equal(r.sms, undefined);
  }
  assert.equal(calls.sms.length, 0);
  assert.equal(calls.optInChecks.length, 0);
});

test('opted-out number (STOP): email still sent, SMS skipped', async () => {
  const { W, calls } = setup({ optIn: { optedIn: false, pendingConfirm: false, optedOut: true } });
  const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '7045550123' });
  assert.equal(r.email.ok, true);
  assert.deepEqual(r.sms, { ok: false, skipped: 'opted_out' });
  assert.equal(calls.sms.length, 0);
});

test('pending double-opt-in (not STOP) and unknown numbers are allowed', async () => {
  for (const optIn of [{ optedIn: false, pendingConfirm: true, optedOut: false }, { optedIn: true, pendingConfirm: false, optedOut: false }, null]) {
    const { W, calls } = setup({ optIn });
    const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '7045550123' });
    assert.equal(r.sms.ok, true);
    assert.equal(calls.sms.length, 1);
  }
});

test('invalid phone: skipped, nothing sent to Twilio', async () => {
  const { W, calls } = setup();
  const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '12345' });
  assert.equal(r.sms.skipped, 'invalid_phone');
  assert.equal(calls.sms.length, 0);
});

test('provider failures are returned, never thrown (signup not broken)', async () => {
  const { W } = setup({ smsOk: false, emailOk: false });
  const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '7045550123' });
  assert.equal(r.email.ok, false);
  assert.equal(r.sms.ok, false);

  const { W: W2 } = setup();
  // a throwing provider is caught too
  const mocks = {
    '@/lib/notifications': {
      formatPhoneE164: () => '+17045550123',
      sendEmailNotification: async () => { throw new Error('boom'); },
      sendSmsNotification: async () => { throw new Error('boom2'); },
    },
    '@/lib/sms-opt-in-store': { getSmsOptIn: async () => { throw new Error('db down'); } },
    '@/lib/rate-limit': { reserveSendQuota: async () => null },
  };
  const W3 = loadTsModule('lib/welcome-onboarding.ts', mocks);
  const r3 = await W3.sendWelcomeOnboarding({ email: 'a@b.co', phone: '7045550123' });
  assert.equal(r3.email.ok, false);
  assert.equal(r3.sms.ok, false);
  assert.ok(W2);
});

test('nothing to send when neither email nor phone', async () => {
  const { W, calls } = setup();
  const r = await W.sendWelcomeOnboarding({});
  assert.equal(r.attempted, false);
  assert.equal(calls.email.length + calls.sms.length, 0);
});

test('idempotency: the second, third and parallel calls never send again', async () => {
  const { W, calls } = setup();
  const { admin, state } = fakeAdmin();
  const input = { admin, userId: 'u1', email: 'pat@example.com', phone: '7045550123', name: 'Pat' };
  const first = await W.maybeSendAndPersistWelcomeOnboarding(input);
  assert.equal(first.attempted, true);
  assert.ok(state.sentAt);
  const second = await W.maybeSendAndPersistWelcomeOnboarding(input);
  assert.equal(second.attempted, false);
  assert.match(second.skippedReason, /already sent/i);
  await Promise.all([1, 2, 3].map(() => W.maybeSendAndPersistWelcomeOnboarding(input)));
  assert.equal(calls.email.length, 1);
  assert.equal(calls.sms.length, 1);
  assert.equal(calls.email[0].opts.idempotencyKey, 'welcome:u1');
});

test('idempotency: already-claimed marker blocks sending entirely', async () => {
  const { W, calls } = setup();
  const { admin } = fakeAdmin({ sentAt: '2026-11-01T00:00:00Z' });
  const r = await W.maybeSendAndPersistWelcomeOnboarding({ admin, userId: 'u1', email: 'a@b.co', phone: '7045550123' });
  assert.equal(r.attempted, false);
  assert.equal(calls.email.length + calls.sms.length, 0);
});

test('fails closed (sends nothing) when the subscription row / marker is unavailable', async () => {
  const { W, calls } = setup();
  const { admin } = fakeAdmin({ rowExists: false });
  const r = await W.maybeSendAndPersistWelcomeOnboarding({ admin, userId: 'u1', email: 'a@b.co', phone: '7045550123' });
  assert.equal(r.attempted, false);
  assert.equal(calls.email.length + calls.sms.length, 0);
});

test('daily send caps are respected per channel', async () => {
  const { W, calls } = setup({ denyQuota: { sms: true } });
  const { admin } = fakeAdmin();
  const r = await W.maybeSendAndPersistWelcomeOnboarding({ admin, userId: 'u1', email: 'a@b.co', phone: '7045550123' });
  assert.equal(r.email.ok, true);
  assert.equal(r.sms, undefined);
  assert.equal(calls.sms.length, 0);
});

test('eligibility: only recently confirmed, non-crew users', () => {
  const now = new Date('2026-12-01T12:00:00Z').getTime();
  const h = (n) => new Date(now - n * 3600_000).toISOString();
  const skip = W0.welcomeSkipReason;
  assert.equal(skip({ id: 'u1', email_confirmed_at: h(1) }, now), null);
  assert.equal(skip({ id: 'u1', confirmed_at: h(48) }, now), null);
  assert.equal(skip({ id: 'u1' }, now), 'email not confirmed');
  assert.equal(skip({ id: 'u1', email_confirmed_at: h(24 * 10) }, now), 'not a new signup');
  assert.equal(skip({ id: 'u1', email_confirmed_at: h(1), app_metadata: { is_crew: true } }, now), 'crew login');
  assert.equal(skip(null, now), 'no user');
});

test('wiring: hooks in billing/status (after(), fire-and-forget) and start-trial; no Profile Videos files touched', () => {
  const status = fs.readFileSync(path.join(root, 'app/api/billing/status/route.ts'), 'utf8');
  const trial = fs.readFileSync(path.join(root, 'app/api/billing/start-trial/route.ts'), 'utf8');
  assert.match(status, /maybeSendAndPersistWelcomeOnboarding/);
  assert.match(status, /welcomeSkipReason\(user\)/);
  assert.match(status, /after\(async \(\) =>/);
  assert.match(status, /welcome_onboarding_sent_at/);
  assert.match(trial, /maybeSendAndPersistWelcomeOnboarding/);
  assert.match(trial, /catch \(welcomeErr\)/);
  // 6-month welcome only when the promo trial was actually granted; never a promo text.
  assert.match(status, /const welcomePromo = promoSignup && !promoTrialActive \? '' : signup\.promo/);
  assert.match(status, /promo: welcomePromo,\s*promoSignup,/);
  assert.match(trial, /promo,/);
  const src = fs.readFileSync(path.join(root, 'lib/welcome-onboarding.ts'), 'utf8');
  assert.doesNotMatch(src, /skipOptInCheck/);
  assert.doesNotMatch(src, /process\.env\.WELCOME_VIDEO_URL/);
  const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
  assert.match(page, /profileParam === 'billing'/);
  assert.match(page, /openAccountOrProfile\('billing'\)/);
  assert.ok(fs.existsSync(path.join(root, 'app/contact/page.tsx')));
});

test('promo=6mo path sends the 6-month welcome (not the tutorial-only one)', async () => {
  const { W, calls } = setup();
  assert.equal(W.getWelcomeContactUrl(), 'https://app.estimateace.com/contact');
  assert.equal(W.isSixMonthPromo('6mo'), true);
  assert.equal(W.isSixMonthPromo('6months'), true);
  assert.equal(W.isSixMonthPromo('180'), true);
  assert.equal(W.isSixMonthPromo('six-months'), true);
  assert.equal(W.isSixMonthPromo('2mo'), false);
  assert.equal(W.isSixMonthPromo('standard'), false);
  assert.equal(W.isSixMonthPromo(''), false);
  assert.equal(W.isSixMonthPromo(null), false);

  const m = W.buildWelcomeEmail({ name: 'Pat Smith', company: 'Pat <b>Roofing</b>', promo: '6mo' });
  assert.equal(m.subject, 'Welcome to EstimateAce: your 6 months are free');
  assert.match(m.text, /^Hi Pat,/);
  assert.match(m.text, /6 months \(180 days\)/);
  assert.match(m.text, /no card required/i);
  assert.match(m.text, /AI Receptionist and extra crew seats are billed separately/);
  assert.match(m.text, /\$29\.99\/month or \$249\/year/);
  assert.match(m.text, /only if you choose to stay/);
  assert.match(m.text, /Contact Us/);
  assert.ok(m.text.includes('https://app.estimateace.com/contact'));
  assert.ok(m.html.includes('href="https://app.estimateace.com/contact"'));
  assert.match(m.html, /EstimateAce/);
  assert.match(m.html, /#059669/);
  assert.ok(!m.html.includes('<b>Roofing</b>'));
  assert.ok(m.html.includes('Pat &lt;b&gt;Roofing&lt;/b&gt;'));
  assertStarterVideos(m.text, m.html);
  assert.doesNotMatch(m.html, /Watch the tutorial videos/);
  assertHomeScreenCopy(m.text, m.html);
  assert.match(m.text, /EstimateAce\n631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
  assert.match(m.html, /EstimateAce<br>631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
  assert.doesNotMatch(m.text + m.html, new RegExp(['Law', 'ton'].join(''), 'i'));

  const r = await W.sendWelcomeOnboarding({
    email: 'pat@example.com',
    name: 'Pat',
    promo: '6mo',
  });
  assert.equal(r.email.ok, true);
  assert.equal(calls.email.length, 1);
  assert.equal(calls.email[0].subject, 'Welcome to EstimateAce: your 6 months are free');
  assert.match(calls.email[0].text, /6 months \(180 days\)/);
  assert.ok(calls.email[0].opts.html.includes('https://app.estimateace.com/contact'));
  assert.ok(calls.email[0].text.includes('https://youtu.be/TMFlCe29sh8'));
  assert.ok(calls.email[0].opts.html.includes('https://www.youtube.com/playlist?list=PLYeS4MSVJuuc'));
  assert.equal(calls.sms.length, 0);
});

test('non-promo path does not send the 6-month welcome', async () => {
  for (const promo of [undefined, null, '', 'standard', '2mo', '2months']) {
    const { W, calls } = setup();
    const m = W.buildWelcomeEmail({ name: 'Pat', promo });
    assert.equal(m.subject, 'Welcome to EstimateAce: 3 videos to get you started');
    assert.doesNotMatch(m.text, /6 months \(180 days\)/);
    assert.doesNotMatch(m.subject, /6 months are free/);
    const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', name: 'Pat', promo });
    assert.equal(r.email.ok, true);
    assert.equal(calls.email[0].subject, 'Welcome to EstimateAce: 3 videos to get you started');
    assert.doesNotMatch(calls.email[0].text, /no card required/i);
  }
});

test('promo=6mo never sends twice (same atomic marker as the regular welcome)', async () => {
  const { W, calls } = setup();
  const { admin, state } = fakeAdmin();
  const input = { admin, userId: 'u1', email: 'pat@example.com', name: 'Pat', promo: '6mo' };
  const first = await W.maybeSendAndPersistWelcomeOnboarding(input);
  assert.equal(first.attempted, true);
  assert.equal(calls.email.length, 1);
  assert.equal(calls.email[0].subject, 'Welcome to EstimateAce: your 6 months are free');
  assert.ok(state.sentAt);
  const second = await W.maybeSendAndPersistWelcomeOnboarding(input);
  assert.equal(second.attempted, false);
  assert.match(second.skippedReason, /already sent/i);
  await Promise.all([1, 2, 3].map(() => W.maybeSendAndPersistWelcomeOnboarding(input)));
  assert.equal(calls.email.length, 1);
});

test('home-screen section is shared, short, and in the 6-month welcome email', () => {
  const section = W0.buildHomeScreenSection('https://app.estimateace.com');
  assertHomeScreenCopy(section.text, section.html);
  const promo = W0.buildWelcomeEmail({ name: 'Pat', promo: '6mo' });
  assert.ok(promo.text.includes(section.text));
  assert.ok(promo.html.includes(section.html));
});

test('starter-videos block is one shared helper used by both welcome emails', () => {
  const block = W0.buildStarterVideosBlock();
  assertStarterVideos(block.text.join('\n'), block.html);
  const generic = W0.buildWelcomeEmail({ name: 'Pat' });
  const promo = W0.buildWelcomeEmail({ name: 'Pat', promo: '6mo' });
  for (const m of [generic, promo]) {
    assert.ok(m.text.includes(block.text.join('\n')));
    assert.ok(m.html.includes(block.html));
    assertStarterVideos(m.text, m.html);
  }
});

test('6-month welcome: only the YouTube channel link + button were replaced; everything else is unchanged', () => {
  const m = W0.buildWelcomeEmail({ name: 'Pat Smith', company: 'Pat <b>Roofing</b>', promo: '6mo' });
  assert.equal(m.subject, 'Welcome to EstimateAce: your 6 months are free');
  assertStarterVideos(m.text, m.html);
  assert.doesNotMatch(m.text + m.html, /Watch the tutorial videos|Here are our quick tutorial videos on YouTube/);
  assert.ok(m.text.includes('You get 6 months (180 days) of EstimateAce membership free, with no card required.'));
  assert.ok(m.text.includes('The AI Receptionist and extra crew seats are billed separately if you choose to add them.'));
  assert.ok(m.text.includes('After 6 months, it is $29.99/month or $249/year — and only if you choose to stay.'));
  assert.ok(m.html.includes('<strong>$29.99/month</strong> or <strong>$249/year</strong>'));
  assert.ok(m.text.includes('Questions? Send them through Contact Us in the app (Profile → Billing / Contact Us):\nhttps://app.estimateace.com/contact'));
  assert.ok(m.html.includes('Open Contact Us'));
  assert.ok(m.text.includes('Log in to get started:\nhttps://app.estimateace.com'));
  assert.ok(m.text.includes('Put EstimateAce on your home screen'));
  assert.ok(m.html.includes('Put EstimateAce on your home screen'));
  assert.ok(m.text.includes('You are receiving this one-time welcome email because you created an EstimateAce account with the 6-month free offer.'));
  assert.match(m.text, /EstimateAce\n631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117/);
  assert.ok(m.html.includes('Pat &lt;b&gt;Roofing&lt;/b&gt;'));
  assert.ok(m.text.indexOf('$249/year') < m.text.indexOf('https://youtu.be/TMFlCe29sh8'));
  assert.ok(m.text.indexOf('Tap Profile in the bottom menu') < m.text.indexOf('Questions? Send them through Contact Us'));
});

test('6-month promo signups get the welcome email but NO welcome text (Nathan, 2026-12-01 5:03 PM ET)', async () => {
  const { W, calls } = setup();
  const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '(704) 555-0123', name: 'Pat', promo: '6mo' });
  assert.equal(r.email.ok, true);
  assert.deepEqual(r.sms, { ok: false, skipped: 'promo_signup' });
  assert.equal(calls.sms.length, 0);
  assert.equal(calls.optInChecks.length, 0);
  assert.match(calls.email[0].subject, /6 months are free/);

  // Persisted path: no SMS quota reserved, no text sent, email still goes out.
  const s2 = setup();
  const { admin } = fakeAdmin();
  const p = await s2.W.maybeSendAndPersistWelcomeOnboarding({ admin, userId: 'u6', email: 'pat@example.com', phone: '7045550123', promo: '6months' });
  assert.equal(p.attempted, true);
  assert.equal(s2.calls.sms.length, 0);
  assert.deepEqual(s2.calls.quota.map((q) => q.kind), ['email']);
  assert.equal(s2.calls.email.length, 1);

  // Standard and 2-month signups still get the text.
  for (const promo of ['', '2mo']) {
    const s3 = setup();
    const r3 = await s3.W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '7045550123', promo });
    assert.equal(r3.sms.ok, true, `promo=${promo || 'standard'}`);
    assert.equal(s3.calls.sms.length, 1);
  }
});

test('promoSignup flag: promo-link signup that did NOT get the promo trial still gets no welcome text', async () => {
  const { W, calls } = setup();
  const r = await W.sendWelcomeOnboarding({ email: 'pat@example.com', phone: '7045550123', promo: '', promoSignup: true });
  assert.deepEqual(r.sms, { ok: false, skipped: 'promo_signup' });
  assert.equal(calls.sms.length, 0);
  assert.doesNotMatch(calls.email[0].subject, /6 months/);
});
