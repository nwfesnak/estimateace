// Run: node --test scripts/test-full-line-item-description.test.mjs
// Long line-item descriptions and 60+ item lists must survive client, email, and send payloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const L = await jiti.import(path.join(root, 'lib/line-item-limits.ts'));
const T = await jiti.import(path.join(root, 'lib/item-translations.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const longDesc = [
  'Remove and replace the existing damaged fascia, soffit, and drip edge along the full south elevation.',
  '',
  'Includes haul-off of debris, matching existing paint sheen, and sealing all penetrations at rake boards.',
  '',
  'A'.repeat(2000),
].join('\n');

assert.ok(longDesc.length > 2000, 'fixture should be well over the old 200-char cap');

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

test('safety caps are large enough for real estimates', () => {
  assert.ok(L.LINE_ITEM_DESCRIPTION_MAX >= 10_000);
  assert.ok(L.LINE_ITEM_LIST_MAX >= 500);
});

test('2000-char multi-paragraph description is preserved by clip helpers and clientSafeLineItem', () => {
  assert.equal(L.clipLineItemDescription(longDesc), longDesc);
  const safe = T.clientSafeLineItem(
    {
      id: 'line-1',
      description: longDesc,
      qty: 1,
      unit: 'LS',
      price: 104.75,
      total: 104.75,
    },
    0
  );
  assert.equal(safe.description, longDesc);
  assert.equal(String(safe.description).length, longDesc.length);
  assert.equal(String(safe.description).includes('A'.repeat(2000)), true);
});

test('60+ line items are not dropped', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({
    id: `line-${i + 1}`,
    description: i === 59 ? longDesc : `Line ${i + 1}: ${'B'.repeat(50)}`,
    qty: 1,
    price: 10,
    total: 10,
  }));
  const kept = L.clipLineItemList(items);
  assert.equal(kept.length, 60);
  assert.equal(kept[59].description, longDesc);
  assert.equal(kept[0].id, 'line-1');
});

test('email body keeps the full description and all 60 items; HTML wraps and escapes', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({
    description: i === 0 ? `${longDesc} & extra` : `Item ${i + 1}`,
    qty: 1,
    price: 10,
    total: 10,
  }));
  const listed = L.clipLineItemList(items);
  const plain = listed
    .map((it, i) => `${i + 1}. ${L.clipLineItemDescription(it.description)}`)
    .join('\n');
  assert.equal(listed.length, 60);
  assert.ok(plain.includes(longDesc), 'plain email text must include the full first description');
  assert.ok(plain.includes('Item 60'), 'plain email text must include the 60th line');
  assert.ok(!plain.includes(longDesc.slice(0, 200) + '…') || plain.includes(longDesc));

  const htmlDesc = escapeHtml(L.clipLineItemDescription(listed[0].description));
  assert.ok(htmlDesc.includes('&amp; extra'), 'email HTML must escape the full description');
  assert.ok(htmlDesc.includes('A'.repeat(2000)));
  assert.ok(L.LINE_ITEM_DESCRIPTION_EMAIL_STYLE.includes('white-space:pre-wrap'));
  assert.ok(L.LINE_ITEM_DESCRIPTION_EMAIL_STYLE.includes('word-break:break-word'));
});

test('client document API no longer cuts descriptions at 200 or items at 40', () => {
  const api = src('app/api/client/document/route.ts');
  assert.match(api, /clipLineItemList\(stripItemTranslations\(items\)\)/);
  assert.match(api, /description: clipLineItemDescription\(it\.description\)/);
  assert.doesNotMatch(api, /\.slice\(0, 200\)/);
  assert.doesNotMatch(api, /\.slice\(0, 40\)\.map/);
  assert.doesNotMatch(api, /stripItemTranslations\(items\)\.slice\(0, 40\)/);
});

test('send route email uses full descriptions and full item lists; SMS keeps the link', () => {
  const sendApi = src('app/api/documents/send/route.ts');
  assert.match(sendApi, /const desc = clipLineItemDescription\(it\.description\)/);
  assert.match(sendApi, /const desc = escapeHtml\(clipLineItemDescription\(it\.description\)\)/);
  assert.match(sendApi, /clipLineItemList\(includedItems\)/);
  assert.match(sendApi, /clipLineItemList\(openOptionalItems\)/);
  assert.match(sendApi, /clipLineItemList\(list\)/);
  assert.match(sendApi, /LINE_ITEM_DESCRIPTION_EMAIL_STYLE/);
  assert.doesNotMatch(sendApi, /it\.description \|\| 'Line item'\)\.slice\(0, 120\)/);
  assert.doesNotMatch(sendApi, /it\.description \|\| 'Line item'\)\.slice\(0, 100\)/);
  assert.doesNotMatch(sendApi, /includedItems\s*\n\s*\.slice\(0, 20\)/);
  assert.doesNotMatch(sendApi, /list\s*\n\s*\.slice\(0, 15\)/);

  // SMS is a short summary: it never includes the long description, and it always keeps the link.
  assert.match(
    sendApi,
    /const smsBody = `\$\{company\}: \$\{docLabel\} \$\{invoiceNumber\} for \$\{jobName\}\. \$\{totalDueLabel\} \$\{money\(totalDueAmount\)\}\. \$\{smsLinkLabel\}: \$\{actionUrl\}/
  );
  assert.match(sendApi, /sendSmsNotification\(phone, smsBody/);
});

test('send payload on the editor keeps long descriptions and 60+ items', () => {
  const page = src('app/page.tsx');
  assert.match(page, /from '@\/lib\/line-item-limits'/);
  assert.match(page, /stripItemTranslations\(clipLineItemList\(items \|\| \[\]\)\)/);
  assert.match(page, /description: clipLineItemDescription\(it\?\.description, ''\)/);
  assert.doesNotMatch(page, /stripItemTranslations\(\(items \|\| \[\]\)\.slice\(0, 40\)\)/);
  assert.doesNotMatch(page, /description: String\(it\?\.description \|\| ''\)\.slice\(0, 500\)/);
  assert.match(page, /whitespace-pre-wrap break-words">\{item\.description\}/);
});

test('client approval page wraps the full description with no line-clamp or ellipsis', () => {
  const approve = src('app/client/approve/page.tsx');
  assert.match(approve, /td className="p-2 text-slate-800 whitespace-pre-wrap break-words"/);
  assert.match(
    approve,
    /span className="block text-sm text-slate-900 whitespace-pre-wrap break-words"\>\{it\.description\}/
  );
  const descBlocks = approve.match(/\{it\.description\}/g) || [];
  assert.ok(descBlocks.length >= 3, 'expected required, optional, and invoice description renders');
  assert.doesNotMatch(approve, /line-clamp/);
  // handle names may still truncate; descriptions must not
  assert.doesNotMatch(approve, /it\.description[^;\n]{0,80}truncate/);
});
