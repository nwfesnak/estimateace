// Run: npm run test:trial-landing
// /trial landing page (Dec 2 2026): copy rules (no spot count, "invoices" not "PDF", no
// Apple Pay / Google Pay claim for client payments, no testimonials), the honest feature
// list, and proof that the sign-up form behavior (promo + UTM pass-through, signup-check,
// Turnstile, #106 guards, #112 messaging, pixels, email-confirm redirect) is untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root }, jsx: { runtime: 'automatic' } });
const src = (p) => readFileSync(path.join(root, p), 'utf8');
const C = await jiti.import(path.join(root, 'lib/trial-landing.ts'));
const L = await jiti.import(path.join(root, 'components/trial/TrialLanding.tsx'));
const M = await jiti.import(path.join(root, 'components/trial/TrialMockups.tsx'));

const OFFERS = [
  ['6mo', '6-month', 180],
  ['2mo', '2-month', 60],
  ['standard', '14-day', 14],
];

/** All landing copy for every offer, plus the server-rendered markup of every section. */
function allCopy() {
  const parts = [];
  for (const [offer, label, days] of OFFERS) {
    for (const full of [false, true]) {
      const h = C.heroCopy(offer, label, full);
      parts.push(h.badge, h.headline, h.highlight, h.sub, h.cta, ...h.points);
    }
    for (const s of C.steps(offer)) parts.push(s.title, s.body);
    for (const f of C.faqItems(offer, label, days)) parts.push(f.q, f.a);
  }
  for (const f of C.FEATURES) parts.push(f.title, f.body, f.note);
  return parts.filter(Boolean).join('\n');
}

function allMarkup(offer = '6mo', label = '6-month', days = 180) {
  const h = React.createElement;
  return [
    h(L.TrialHeader),
    h(L.TrialHero, { offer, trialLabel: label, offerFull: false, standardTrialHref: '/trial' }),
    h(L.TrialFeatures),
    h(L.TrialShowcase),
    h(L.TrialSteps, { offer }),
    h(L.TrialFaq, { offer, trialLabel: label, trialDays: days }),
    h(L.TrialFooter),
    h(M.EstimateMockup),
  ]
    .map((el) => renderToStaticMarkup(el))
    .join('\n');
}
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('6-month hero: 6 months free, no card, "Limited free accounts left" (never a number)', () => {
  const h = C.heroCopy('6mo', '6-month', false);
  assert.equal(h.badge, 'Limited free accounts left');
  assert.equal(C.SPOTS_LEFT_LABEL, 'Limited free accounts left');
  assert.match(`${h.headline} ${h.highlight}`, /Free for 6 months/);
  assert.match(h.sub, /No credit card needed/);
  assert.ok(h.points.includes('No credit card needed'));
  assert.ok(h.points.includes('Cancel anytime'));
  const markup = renderToStaticMarkup(
    React.createElement(L.TrialHero, { offer: '6mo', trialLabel: '6-month', offerFull: false, standardTrialHref: '/trial' })
  );
  assert.match(text(markup), /Limited free accounts left/);
  assert.match(text(markup), /Free for 6 months/);
});

test('sold-out 6-month offer: hero drops the "left" badge and points to the standard trial', () => {
  const h = C.heroCopy('6mo', '6-month', true);
  assert.equal(h.badge, null);
  assert.match(h.headline, /offer is full/);
  const markup = renderToStaticMarkup(
    React.createElement(L.TrialHero, { offer: '6mo', trialLabel: '6-month', offerFull: true, standardTrialHref: '/trial?plan=yearly' })
  );
  assert.match(markup, /href="\/trial\?plan=yearly"/);
  assert.doesNotMatch(text(markup), /Limited free accounts left|Free for 6 months/);
});

test('standard and 2-month heroes never claim "no card" or show the promo badge', () => {
  for (const [offer, label] of [['standard', '14-day'], ['2mo', '2-month']]) {
    const h = C.heroCopy(offer, label, false);
    assert.doesNotMatch(JSON.stringify(h), /no credit card|No credit card|Limited free accounts left|6 months/i, offer);
    assert.match(h.sub, /not charged until the trial ends/i);
  }
});

test('the remaining spot count is never shown or even read by the landing page', () => {
  const copy = `${allCopy()}\n${text(allMarkup())}`;
  for (const re of [/\b\d+\s*(free\s+)?(spots?|accounts?)\b/i, /\bof 20\b/, /first 20/i, /\b20\b/, /spots? (left|remaining)/i, /\bremaining\b/i]) {
    assert.doesNotMatch(copy, re, `landing copy must not match ${re}`);
  }
  for (const f of ['components/trial/TrialLanding.tsx', 'components/trial/TrialMockups.tsx', 'lib/trial-landing.ts']) {
    assert.doesNotMatch(src(f), /\.remaining|\.limit\b|promo-spots/, `${f} must not read spot counts`);
  }
  // The page still only keeps the open/closed flag from the status API.
  const page = src('app/trial/page.tsx');
  assert.match(page, /setSpots\(\{ open: d\.open \}\)/);
  assert.doesNotMatch(page, /spots\.remaining|spots\?\.remaining|spots\.limit|spots\?\.limit/);
});

test('wording rules: "invoices" not "PDF"; client payments mention card, Apple Pay, Google Pay or bank', () => {
  const copy = `${allCopy()}\n${text(allMarkup())}`;
  assert.doesNotMatch(copy, /\bpdfs?\b/i);
  assert.match(copy, /pays? the deposit online by card, Apple Pay, Google Pay or bank/i);
  assert.match(copy, /Apple Pay/);
  assert.match(copy, /Google Pay/);
  assert.match(copy, /\binvoices?\b/i);
  // The short "card or bank" phrase must not appear without the wallets.
  assert.doesNotMatch(copy, /by card or bank/i);
});

test('no testimonials, ratings, user counts or logos', () => {
  const copy = `${allCopy()}\n${text(allMarkup())}`;
  const claim = copy.match(/testimonial|trusted by|\brated\b|\d(\.\d)? ?(out of 5|stars?)|★|⭐|\b\d[\d,]*\+?\s*(contractors|users|customers|businesses|companies|teams)\b|#1|award[- ]winning|5-star/i);
  assert.ok(!claim, `unsupported social-proof claim: ${claim && claim[0]}`);
  const markup = allMarkup();
  assert.doesNotMatch(markup, /<img\b/i, 'landing uses CSS/SVG mockups, no images or logos');
  assert.doesNotMatch(src('components/trial/TrialLanding.tsx'), /next\/image|<img\b/);
});

test('honest feature list: exactly the six verified features, with the real limits spelled out', () => {
  assert.deepEqual(
    C.FEATURES.map((f) => f.id),
    ['estimates-invoices', 'ai-help', 'lidar-scan', 'photos', 'approve-pay', 'crew-calendar']
  );
  const by = Object.fromEntries(C.FEATURES.map((f) => [f.id, f]));
  assert.match(by['lidar-scan'].note, /EstimateAce iPhone and iPad app/);
  assert.match(by['lidar-scan'].note, /LiDAR Pro iPhones and iPad Pro/);
  assert.match(by['lidar-scan'].note, /App Store listing is coming soon/);
  assert.match(by['lidar-scan'].body, /Type in length, width and height/);
  assert.match(by['crew-calendar'].note, /Extra crew seats are billed separately/);
  assert.match(by['approve-pay'].body, /card, Apple Pay, Google Pay or bank/);
  assert.match(by['approve-pay'].note, /your own Stripe account/);
  assert.match(by.photos.body, /taps a photo to open it full screen/);
  assert.match(by['ai-help'].note, /labeled as AI concepts/);
  const markup = renderToStaticMarkup(React.createElement(L.TrialFeatures));
  for (const f of C.FEATURES) assert.match(markup, new RegExp(`data-feature="${f.id}"`));
});

test('FAQ: no card for 6mo, cancel anytime, membership-only promo; no after-trial promises', () => {
  const faq = C.faqItems('6mo', '6-month', 180);
  const q = (re) => faq.find((i) => re.test(i.q));
  assert.match(q(/credit card/).a, /^No\. The 6-month free trial starts without a credit card/);
  assert.equal(faq.find((i) => /after the 6 months|when the trial ends/i.test(i.q)), undefined);
  const landing = `${allCopy()}\n${text(allMarkup())}`;
  assert.doesNotMatch(landing, /never charged automatically/i);
  assert.doesNotMatch(landing, /do not delete your account|don't delete your account|does not delete your account/i);
  assert.doesNotMatch(landing, /just because your trial ended/i);
  assert.match(q(/cancel anytime/i).a, /Profile > Billing > Manage billing/);
  assert.match(q(/free trial include/).a, /membership only\. AI Receptionist and additional crew seats are billed separately/);
  assert.match(q(/customers pay me/).a, /card, Apple Pay, Google Pay or bank/);
  assert.match(q(/need to use it/).a, /LiDAR Pro iPhone or iPad Pro/);
  // Card-required offers are honest that a card is collected.
  const std = C.faqItems('standard', '14-day', 14);
  assert.match(std[0].a, /card is added at secure checkout/i);
  assert.equal(std.find((i) => /when the trial ends/i.test(i.q)), undefined);
});

test('every call to action targets the sign-up section, which exists in the page', () => {
  const page = src('app/trial/page.tsx');
  assert.equal(L.SIGNUP_SECTION_ID, 'signup');
  assert.equal(L.SIGNUP_FIRST_FIELD_ID, 'trial-company');
  assert.match(page, /id=\{SIGNUP_SECTION_ID\}/);
  assert.match(page, /id="trial-company"/);
  const markup = allMarkup();
  const ctas = markup.match(/data-testid="trial-cta-[a-z]+"/g) || [];
  assert.ok(ctas.length >= 4, `expected repeated CTAs, got ${ctas.length}`);
  assert.equal((markup.match(/href="#signup"/g) || []).length, ctas.length);
  // Form labels are tied to their inputs.
  for (const id of ['company', 'name', 'email', 'phone', 'password', 'password2']) {
    assert.match(page, new RegExp(`htmlFor="trial-${id}"`));
    assert.match(page, new RegExp(`id="trial-${id}"`));
  }
});

test('accessibility basics: one h1, labelled sections, native <details> FAQ, reduced-motion safe', () => {
  const markup = allMarkup();
  assert.equal((markup.match(/<h1\b/g) || []).length, 1);
  assert.equal((markup.match(/<details\b/g) || []).length, 5);
  assert.match(markup, /aria-labelledby="trial-faq-title"/);
  assert.match(markup, /motion-safe:animate-pulse/);
  assert.match(src('components/trial/TrialLanding.tsx'), /prefers-reduced-motion/);
  // Mockups are labelled images; decorative contents are hidden from screen readers.
  assert.match(markup, /role="img" aria-label="Sample estimate screen/);
});

test('sign-up behavior untouched: promo + UTM pass-through, signup-check, Turnstile, #106/#112, pixels, email-confirm redirect', () => {
  const page = src('app/trial/page.tsx');
  // promo param + retired promo handling
  assert.match(page, /const rawPromo = searchParams\.get\('promo'\);/);
  assert.match(page, /const promo = retiredPromo \? null : rawPromo;/);
  assert.match(page, /router\.replace\(`\/trial\$\{initialPlan === 'yearly' \? '\?plan=yearly' : ''\}`\)/);
  // UTM / attribution
  assert.match(page, /captureAttribution\(searchParams\)/);
  assert.match(page, /preferred_plan: plan,\n\s+promo: promo \|\| '',\n\s+\.\.\.\(attribution \? \{ attribution \} : \{\}\)/);
  assert.match(page, /promo: promo \|\| undefined,\n\s+trialDays,\n\s+\.\.\.\(attribution \? \{ attribution \} : \{\}\)/);
  // email-confirm redirect keeps plan + promo
  assert.match(page, /emailRedirectTo: `\$\{window\.location\.origin\}\/\?plan=\$\{plan\}\$\{promo \? `&promo=\$\{encodeURIComponent\(promo\)\}` : ''\}`/);
  assert.match(page, /window\.location\.href = `\$\{APP_HOME\}\?trial=started&plan=\$\{plan\}\$\{\n\s+promo \? `&promo=\$\{encodeURIComponent\(promo\)\}` : ''\n\s+\}`;/);
  // server pre-check + Turnstile
  assert.match(page, /fetch\('\/api\/auth\/signup-check', \{\n\s+method: 'POST'/);
  assert.match(page, /<TurnstileWidget key=\{`signup-captcha-\$\{captchaNonce\}`\} action="signup" onToken=\{setCaptchaToken\} \/>/);
  assert.match(page, /if \(turnstileEnabled && !captchaToken\)/);
  assert.match(page, /\.\.\.captchaOption\(usedCaptchaToken\)/);
  // #112 trial-block messaging + #106 repeat-trial copy
  assert.match(page, /trialJson\.code === 'trial_not_available'/);
  assert.match(page, /A free trial is not available for this account\./);
  assert.match(page, /unless this email or phone number has already used an EstimateAce free trial/);
  assert.match(page, /A free trial was already used with this email or phone number/);
  // analytics: pixels fire exactly once, on a started 6-month trial
  assert.equal((page.match(/trackSignupConversion\(/g) || []).length, 1);
  assert.equal((page.match(/trackXPromoClaim\(/g) || []).length, 1);
  assert.match(page, /if \(cappedOffer && trialStarted\) \{\n\s+trackSignupConversion\(data\.session\.user\.id, '6mo'\);\n\s+trackXPromoClaim\(data\.session\.user\.id, undefined, undefined, \{\n\s+deferUntilNextPage: true,\n\s+\}\);/);
  // plan prices, billing notice, native-app notice and membership-only copy remain in the form
  assert.match(page, /const planPrice = plan === 'yearly' \? '\$249\/year' : '\$29\.99\/month';/);
  assert.match(page, /if \(nativeApp\) return <NativeSignupNotice \/>;/);
  assert.match(page, /\$\{PROMO_COVERS_MEMBERSHIP_ONLY\}/);
  assert.match(page, /Limited free trials remain/);
  assert.match(page, /This \{trialLabel\} offer is full/);
  // landing sections never carry sign-up logic
  const landing = src('components/trial/TrialLanding.tsx');
  assert.doesNotMatch(landing, /supabase|signUp|fetch\(|trackSignup|trackXPromo|captureAttribution|localStorage/);
});

test('landing sections are hidden once the account is created, so the confirmation stays in focus', () => {
  const page = src('app/trial/page.tsx');
  assert.match(page, /\{!signupComplete && \(\n\s+<>\n\s+<TrialHero/);
  assert.match(page, /<TrialFaq offer=\{offer\} trialLabel=\{trialLabel\} trialDays=\{trialDays\} \/>/);
  assert.match(page, /document\.getElementById\(SIGNUP_SECTION_ID\)\?\.scrollIntoView\(\{ block: 'start' \}\);/);
});

test('no new runtime dependencies (page uses only react, next, lucide-react already in package.json)', () => {
  const pkg = JSON.parse(src('package.json'));
  assert.ok(pkg.dependencies['lucide-react']);
  for (const f of ['components/trial/TrialLanding.tsx', 'components/trial/TrialMockups.tsx', 'lib/trial-landing.ts']) {
    for (const m of src(f).matchAll(/from '([^']+)'/g)) {
      const spec = m[1];
      if (spec.startsWith('@/') || spec.startsWith('.')) continue;
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      assert.ok(['react', 'next', 'lucide-react'].includes(name) || pkg.dependencies[name], `${f} imports ${spec}`);
    }
  }
});
