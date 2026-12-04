// Run: node --test scripts/test-line-item-order.test.mjs — reorder estimate / invoice line items
// (drag handle + move up / down), keeping per-line data attached and totals unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const O = await jiti.import(path.join(root, 'lib/line-item-order.ts'));
const OPT = await jiti.import(path.join(root, 'lib/optional-line-items.ts'));
const DT = await jiti.import(path.join(root, 'lib/document-totals.ts'));
const JR = await jiti.import(path.join(root, 'lib/job-render-placement.ts'));
const DS = await jiti.import(path.join(root, 'lib/document-sync.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const ids = (list) => list.map((x) => x.id);
const lines = () => [
  { id: 1, description: 'Tear off old shingles', qty: 20, unit: 'SQ', price: 100, total: 2000 },
  {
    id: 2,
    description: 'New architectural shingles',
    qty: 20,
    unit: 'SQ',
    price: 350,
    total: 7000,
    photos: ['u/line-photo/a.jpg', 'u/line-photo/b.jpg'],
    translation: 'Tejas arquitectónicas nuevas',
    translationLang: 'es',
    translationSource: 'New architectural shingles',
  },
  { id: 3, description: 'Gutter guards (optional)', qty: 1, price: 450, total: 450, optional: true, clientSelected: true },
  { id: 4, description: 'Cleanup', qty: 1, price: 150, total: 150 },
];

test('moveLineItem: drag line 2 to where line 1 is, and down past other lines', () => {
  const l = lines();
  assert.deepEqual(ids(O.moveLineItem(l, 1, 0)), [2, 1, 3, 4]);
  assert.deepEqual(ids(O.moveLineItem(l, 0, 2)), [2, 3, 1, 4]);
  assert.deepEqual(ids(O.moveLineItem(l, 3, 0)), [4, 1, 2, 3]);
  assert.deepEqual(ids(l), [1, 2, 3, 4], 'input array is not mutated');
});

test('moveLineItemStep: up / down one slot', () => {
  const l = lines();
  assert.deepEqual(ids(O.moveLineItemStep(l, 2, -1)), [1, 3, 2, 4]);
  assert.deepEqual(ids(O.moveLineItemStep(l, 2, 1)), [1, 2, 4, 3]);
});

test('bounds: ends and bad indexes are no-ops (same order)', () => {
  const l = lines();
  for (const [from, to] of [[0, -1], [3, 4], [-1, 0], [4, 0], [1, 1], [0.5, 1], [1, NaN]]) {
    assert.deepEqual(ids(O.moveLineItem(l, from, to)), [1, 2, 3, 4], `from=${from} to=${to}`);
  }
  assert.equal(O.canMoveLineItem(0, -1, 4), false);
  assert.equal(O.canMoveLineItem(0, 1, 4), true);
  assert.equal(O.canMoveLineItem(3, 1, 4), false);
  assert.equal(O.canMoveLineItem(3, -1, 4), true);
  assert.equal(O.canMoveLineItem(0, 1, 1), false);
  assert.deepEqual(O.moveLineItem(undefined, 0, 1), []);
});

test('dropIndexFromPointerY: slot from pointer Y vs card midpoints', () => {
  const rects = [
    { top: 0, bottom: 100 },
    { top: 110, bottom: 210 },
    { top: 220, bottom: 320 },
  ];
  assert.equal(O.dropIndexFromPointerY(-50, rects), 0);
  assert.equal(O.dropIndexFromPointerY(49, rects), 0);
  assert.equal(O.dropIndexFromPointerY(51, rects), 1);
  assert.equal(O.dropIndexFromPointerY(160, rects), 2);
  assert.equal(O.dropIndexFromPointerY(999, rects), 2);
  assert.equal(O.dropIndexFromPointerY(10, []), 0);
});

test('per-line data stays attached: photos, translation, optional/selected, breakdown', () => {
  const l = lines();
  l[3].materialsList = [{ description: 'Bags', qty: 2, unitPrice: 5 }];
  const next = O.moveLineItem(l, 1, 3); // line 2 → bottom
  assert.deepEqual(ids(next), [1, 3, 4, 2]);
  const moved = next[3];
  assert.equal(moved, l[1], 'same object reference moved');
  assert.deepEqual(moved.photos, ['u/line-photo/a.jpg', 'u/line-photo/b.jpg']);
  assert.equal(moved.translation, 'Tejas arquitectónicas nuevas');
  const opt = next.find((x) => x.id === 3);
  assert.equal(opt.optional, true);
  assert.equal(opt.clientSelected, true);
  assert.deepEqual(next.find((x) => x.id === 4).materialsList, [{ description: 'Bags', qty: 2, unitPrice: 5 }]);
});

test('AI renderings placed on a line follow that line (keyed by line id, not position)', () => {
  const l = lines();
  const renderings = [
    { id: 'r1', placement: 'line', lineItemId: 2, resultPath: 'u/render/r1.jpg' },
    { id: 'r2', placement: 'section', lineItemId: null, resultPath: 'u/render/r2.jpg' },
  ];
  const next = O.reorderLineItems(l, 1, 0).items;
  assert.deepEqual(ids(next), [2, 1, 3, 4]);
  const lineIds = next.map((x) => x.id);
  assert.equal(JR.renderingPlacement(renderings[0], lineIds), 'line');
  const newIndex = next.findIndex((x) => String(x.id) === String(renderings[0].lineItemId));
  assert.equal(newIndex, 0, 'rendering now shows under the line at its new position');
});

test('totals unchanged after reorder (document grand total + optional-aware quote totals)', () => {
  const l = lines();
  const doc = { items: l, taxRate: 7, discountValue: 10, discountType: 'percent' };
  const before = DT.computeDocumentGrandTotal(doc);
  const quoteBefore = OPT.quoteTotalsForItems({ items: l, selectedIds: ['3'], taxRate: 7 });
  const next = O.moveLineItem(l, 3, 0);
  assert.equal(DT.computeDocumentGrandTotal({ ...doc, items: next }), before);
  assert.deepEqual(OPT.quoteTotalsForItems({ items: next, selectedIds: ['3'], taxRate: 7 }), quoteBefore);
});

test('estimate → invoice conversion keeps the reordered order (conversion copies items as-is)', () => {
  const page = src('app/page.tsx');
  const start = page.indexOf('const convertToInvoice = async ()');
  assert.ok(start > 0);
  const body = page.slice(start, start + 9000);
  assert.match(body, /\n\s+items,\n/, 'convertToInvoice persists the items array unchanged');
  assert.doesNotMatch(body.slice(0, body.indexOf('items,') + 6), /items\s*\.\s*(sort|reverse)\(/);
  const reordered = O.moveLineItem(lines(), 1, 0);
  const invoice = { documentType: 'invoice', items: reordered };
  assert.deepEqual(ids(invoice.items), [2, 1, 3, 4]);
});

test('lines without an id get a stable id before moving; idx-N rendering refs are remapped', () => {
  const legacy = [
    { description: 'A', total: 10 },
    { id: 5, description: 'B', total: 20 },
    { description: 'C', total: 30 },
  ];
  let n = 0;
  const r = O.reorderLineItems(legacy, 2, 0, (i) => `stable-${i}-${n++}`);
  assert.equal(r.moved, true);
  assert.deepEqual(r.items.map((x) => x.description), ['C', 'A', 'B']);
  assert.deepEqual(r.assigned.map((a) => a.index), [0, 2]);
  for (const it of r.items) assert.ok(O.lineHasId(it));
  assert.equal(r.items[2].id, 5, 'existing ids untouched');
  // Before the move, "C" was idx-2 and "A" idx-0. After ids, those keys map to the new ids.
  const renderings = [
    { id: 'x', placement: 'line', lineItemId: 'idx-2' },
    { id: 'y', placement: 'line', lineItemId: 'idx-0' },
    { id: 'z', placement: 'line', lineItemId: 5 },
  ];
  const remapped = O.remapRenderingLineRefs(renderings, r.assigned);
  const cId = r.items[0].id;
  const aId = r.items[1].id;
  assert.equal(remapped[0].lineItemId, cId);
  assert.equal(remapped[1].lineItemId, aId);
  assert.equal(remapped[2].lineItemId, 5);
  // Client-facing fallback key now equals the stable id regardless of position.
  assert.equal(OPT.lineOptionId(r.items[0], 0), cId);
});

test('withStableLineIds: no missing ids → same objects, nothing assigned', () => {
  const l = lines();
  const s = O.withStableLineIds(l);
  assert.equal(s.changed, false);
  s.items.forEach((it, i) => assert.equal(it, l[i]));
  const renderings = [{ lineItemId: 'idx-0' }];
  assert.equal(O.remapRenderingLineRefs(renderings, []), renderings);
});

test('multi-device sync keeps the reordered order when this tab reordered', () => {
  const base = lines();
  const local = O.moveLineItem(base, 1, 0);
  const merged = DS.mergeLineItems(base, local, base);
  assert.deepEqual(ids(merged), [2, 1, 3, 4]);
});

test('editor wiring: handle + up/down buttons on each line card; customer views read array order', () => {
  const page = src('app/page.tsx');
  const controls = src('components/LineItemOrderControls.tsx');
  assert.match(page, /data-line-order-index=\{idx\}/);
  assert.match(page, /<LineItemOrderControls\s+index=\{idx\}\s+count=\{items\.length\}\s+onMove=\{moveLineItemTo\}/);
  assert.match(controls, /data-testid="line-order-handle"/);
  assert.match(controls, /data-testid="line-order-up"/);
  assert.match(controls, /data-testid="line-order-down"/);
  assert.match(controls, /touchAction: 'none'/, 'handle opts out of touch scrolling');
  assert.match(controls, /onPointerDown=\{onPointerDown\}/, 'pointer events: mouse + touch');
  assert.match(controls, /aria-label=\{`Move line \$\{index \+ 1\} up`\}/);
  assert.match(controls, /aria-label=\{`Move line \$\{index \+ 1\} down`\}/);
  // items is an autosave dependency → the new order is saved.
  const auto = page.indexOf('if (view === \'editor\') debouncedSave();');
  assert.ok(auto > 0);
  assert.match(page.slice(auto, auto + 1500), /\n\s+items,\n/);
  // No sorting of line items in the send / client paths.
  for (const f of ['app/api/documents/send/route.ts', 'app/api/client/document/route.ts', 'app/client/approve/page.tsx']) {
    const s = src(f);
    assert.doesNotMatch(s, /\b(items|docItems|includedItems|openOptionalItems|requiredItems|optionalItems)\s*(\.\s*(slice|filter)\([^)]*\))?\s*\.\s*(sort|reverse)\(/, f);
  }
});
