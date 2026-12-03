// Run: node --test scripts/test-email-photo-links.test.mjs
// Sent estimate / invoice email: clearer main button, amount line, SMS label, tappable photos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const E = await jiti.import(path.join(root, 'lib/email-line-photos.ts'));
const A = await jiti.import(path.join(root, 'lib/email-action-labels.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const APPROVE = 'https://app.estimateace.com/client/approve?token=abc.def';
const SIGNED = 'https://x.supabase.co/storage/v1/object/sign/media/u/line-photo/1.jpg?token=SECRET';

/** Every href in the html. */
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test('main button says the client can look first; invoice says View invoice', () => {
  assert.equal(A.emailButtonLabel('estimate', true), 'View estimate & photos');
  assert.equal(A.emailButtonLabel('estimate', false), 'View estimate');
  assert.equal(A.emailButtonLabel('invoice', true), 'View invoice');
  assert.equal(A.emailButtonLabel('invoice', false), 'View invoice');
  assert.equal(A.emailSmsLinkLabel('estimate'), 'View & approve');
  assert.equal(A.emailSmsLinkLabel('invoice'), 'View & pay');
});

test('line under the button shows the amount and that approve / pay is on the next page', () => {
  const base = { totalDueLabel: 'Deposit due', totalDueAmount: 500, moneyText: '$500.00' };
  assert.equal(
    A.emailButtonSublineText({ ...base, documentType: 'estimate', amountDueNow: 500 }),
    'Deposit due $500.00 — you can approve and pay on the next page.'
  );
  assert.equal(
    A.emailButtonSublineText({ ...base, documentType: 'invoice', amountDueNow: 500, totalDueLabel: 'Balance due' }),
    'Balance due $500.00 — you can pay on the next page.'
  );
  assert.match(
    A.emailButtonSublineText({ ...base, documentType: 'estimate', amountDueNow: 0, totalDueAmount: 0 }),
    /approve this estimate on the next page/
  );
  assert.match(
    A.emailButtonSublineText({ ...base, documentType: 'invoice', amountDueNow: 0, totalDueAmount: 0 }),
    /next page/
  );
});

test('line photo thumbnails link to the approve URL, never to the raw image URL', () => {
  const html = E.emailLinePhotoThumbsHtml([SIGNED, SIGNED + '2'], esc, APPROVE);
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.deepEqual(hrefs(html), [APPROVE, APPROVE]);
  assert.equal((html.match(/<img /g) || []).length, 2);
  // The signed URL appears only as <img src>, never as a link.
  assert.ok(!hrefs(html).some((h) => h.includes('supabase')));
  assert.match(html, /<a [^>]*><img src="https:\/\/x\.supabase\.co/);
});

test('site photos block: every thumbnail linked to approve URL + "Tap a photo" hint', () => {
  const html = E.emailSitePhotosBlockHtml(
    [SIGNED, SIGNED + 'b'],
    [{ caption: 'Line 1: Paint', urls: [SIGNED + 'c'] }],
    esc,
    APPROVE
  );
  assert.equal((html.match(/<img /g) || []).length, 3);
  assert.equal((html.match(/<a /g) || []).length, 3);
  assert.deepEqual([...new Set(hrefs(html))], [APPROVE]);
  assert.match(html, /Tap a photo to view it larger/);
  assert.match(html, /Site photos/);
});

test('renderings: before and after pictures link to the approve URL', () => {
  const html = E.emailRenderingsBlockHtml(
    [{ lineDescription: 'Deck', notes: '', beforeUrl: SIGNED, afterUrl: SIGNED + 'z' }],
    esc,
    APPROVE
  );
  assert.equal((html.match(/<img /g) || []).length, 2);
  assert.deepEqual(hrefs(html), [APPROVE, APPROVE]);
  assert.match(html, /AI Rendering Photos/);
  assert.match(html, /This is only an AI rendering\. Final results may vary\./);
  assert.match(html, /Tap a photo to view it larger/);
  assert.equal(E.emailRenderingsBlockHtml([], esc, APPROVE), '');
});

test('no https link → thumbnails render unlinked (no broken or raw-image links)', () => {
  for (const bad of [undefined, '', 'http://insecure.example/x', 'javascript:alert(1)']) {
    const line = E.emailLinePhotoThumbsHtml([SIGNED], esc, bad);
    const site = E.emailSitePhotosBlockHtml([SIGNED], [], esc, bad);
    assert.equal(hrefs(line).length, 0);
    assert.equal(hrefs(site).length, 0);
    assert.doesNotMatch(site, /Tap a photo/);
  }
  assert.equal(E.emailLinePhotoThumbsHtml([], esc, APPROVE), '');
  assert.equal(E.emailSitePhotosBlockHtml([], [], esc, APPROVE), '');
});

test('link URL is HTML-escaped inside the href', () => {
  const html = E.emailLinePhotoThumbsHtml([SIGNED], esc, 'https://a.example/x?token=1&y="2"');
  assert.match(html, /href="https:\/\/a\.example\/x\?token=1&amp;y=&quot;2&quot;"/);
});

test('send route wires the new labels, the amount line, the photo links and the SMS text', () => {
  const r = src('app/api/documents/send/route.ts');
  assert.match(r, /emailButtonLabel\(docKind, hasEmailPhotos\)/);
  assert.match(r, /emailButtonSublineText\(\{/);
  assert.match(r, /\$\{payButtonSubline \? `<p /);
  // Button still opens the same approve link.
  assert.match(r, /<a href="\$\{escapeHtml\(actionUrl\)\}"/);
  assert.match(r, /emailLinePhotoThumbsHtml\(linePhotoUrls\[String\(it\.id\)\], escapeHtml, actionUrl\)/);
  assert.match(r, /emailSitePhotosBlockHtml\(sitePhotoUrls, siteLinePhotos, escapeHtml, actionUrl\)/);
  assert.match(r, /emailRenderingsBlockHtml\(jobRenderings, escapeHtml, actionUrl\)/);
  assert.match(r, /\$\{smsLinkLabel\}: \$\{actionUrl\}/);
  assert.doesNotMatch(r, /Approve and pay \$\{/);
  assert.doesNotMatch(r, /`Pay now: \$\{actionUrl\}`/);
});
