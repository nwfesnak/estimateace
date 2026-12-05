// Run: npm run test:first-estimate-guide
// "Send your first estimate" guide: show/hide gating, step progress, sample job, wiring.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const nodeRequire = createRequire(import.meta.url);
const root = process.cwd();
const cache = new Map();

function loadTsModule(relPath) {
  const full = path.join(root, relPath);
  if (cache.has(full)) return cache.get(full).exports;
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  cache.set(full, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      for (const ext of ['.ts', '.tsx']) {
        if (fs.existsSync(path.join(root, target + ext))) return loadTsModule(target + ext);
      }
    }
    return nodeRequire(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const g = loadTsModule('lib/first-estimate-guide.ts');

const AFTER = '2026-12-06T15:00:00.000Z';
const BEFORE = '2026-11-28T15:00:00.000Z';
const draft = (id, created_at = AFTER, extra = {}) => ({
  id,
  invoiceNumber: id,
  user_id: 'u1',
  documentType: id.startsWith('INV') ? 'invoice' : 'estimate',
  created_at,
  paymentStatus: 'pending',
  amountPaid: 0,
  profile: {},
  ...extra,
});
const settingsRow = { id: 'SETTINGS-u1', documentType: 'settings', jobName: '__settings__', profile: {} };
const recurringRow = { id: 'REC-1', documentType: 'recurring_plan', created_at: BEFORE };

const decide = (over = {}) =>
  g.firstEstimateGuideDecision({
    isCrew: false,
    loaded: true,
    state: {},
    docs: g.summarizeDocsForGuide([]),
    ...over,
  });

test('brand-new account with no documents sees the guide', () => {
  assert.equal(decide(), 'show');
  assert.equal(
    g.shouldShowFirstEstimateGuide({ isCrew: false, loaded: true, state: {}, docs: g.summarizeDocsForGuide([settingsRow]) }),
    true
  );
});

test('existing account that never saved an estimate (e.g. signed up, never came back) sees it', () => {
  // Only settings + recurring rows, no EST/INV: nothing was ever sent.
  assert.equal(decide({ docs: g.summarizeDocsForGuide([settingsRow, recurringRow]) }), 'show');
});

test('hidden while loading, for crew, or before the lists arrive', () => {
  assert.equal(decide({ loaded: false }), 'loading');
  assert.equal(decide({ docs: null }), 'loading');
  assert.equal(decide({ isCrew: true }), 'crew');
  assert.equal(g.shouldShowFirstEstimateGuide({ isCrew: false, loaded: false, state: null, docs: null }), false);
});

test('Hide / Skip persists and wins', () => {
  assert.equal(decide({ state: { dismissedAt: AFTER } }), 'dismissed');
  // From the raw SETTINGS profile shape too
  assert.equal(decide({ state: g.readFirstEstimateGuideState({ firstEstimateGuide: { dismissedAt: AFTER } }) }), 'dismissed');
});

test('first send hides it for good', () => {
  assert.equal(decide({ state: { firstSentAt: AFTER } }), 'already_sent');
  // New drafts after tracking began, sent → hidden
  assert.equal(
    decide({ state: { firstSentAt: AFTER }, docs: g.summarizeDocsForGuide([draft('EST-0001')]) }),
    'already_sent'
  );
});

test('a new account with an unsent draft still sees it (first send not done yet)', () => {
  assert.equal(decide({ docs: g.summarizeDocsForGuide([draft('EST-0001')]) }), 'show');
});

test('existing users with sent / approved / paid / archived work never see it', () => {
  const cases = [
    draft('INV-0001', AFTER, { profile: { _invoiceSentAt: AFTER } }),
    draft('EST-0002', AFTER, { profile: { _estimateApprovedAt: AFTER } }),
    draft('EST-0003', AFTER, { amountPaid: 104.75 }),
    draft('INV-0004', AFTER, { paymentStatus: 'paid' }),
  ];
  for (const row of cases) {
    assert.equal(decide({ docs: g.summarizeDocsForGuide([row]) }), 'has_activity', row.id);
  }
  assert.equal(decide({ docs: g.summarizeDocsForGuide([], [draft('INV-0009')]) }), 'has_activity');
});

test('documents saved before send tracking existed count as already sending', () => {
  assert.equal(decide({ docs: g.summarizeDocsForGuide([draft('EST-0001', BEFORE)]) }), 'legacy_documents');
  // No created date = unknown age = treat as legacy (safe side: hide)
  assert.equal(decide({ docs: g.summarizeDocsForGuide([draft('EST-0001', null)]) }), 'legacy_documents');
  // One legacy doc among new ones still hides it
  assert.equal(
    decide({ docs: g.summarizeDocsForGuide([draft('EST-0002'), draft('EST-0001', BEFORE)]) }),
    'legacy_documents'
  );
});

test('summary ignores settings, recurring, and reserved rows', () => {
  const s = g.summarizeDocsForGuide([settingsRow, recurringRow, { id: 'RECEPTIONIST-SECRETS-u1' }, null, 5]);
  assert.deepEqual(s, { documentCount: 0, hasSendActivity: false, hasLegacyDocuments: false });
  const s2 = g.summarizeDocsForGuide([draft('EST-0001'), draft('INV-0002')]);
  assert.equal(s2.documentCount, 2);
});

test('merge never clears a mark (stale profile save cannot bring the guide back)', () => {
  const merged = g.mergeFirstEstimateGuideState(
    { firstSentAt: '2026-12-07T10:00:00.000Z' },
    {},
    { firstSentAt: '2026-12-06T10:00:00.000Z', dismissedAt: 'not a date' },
    null,
    { dismissedAt: '2026-12-08T10:00:00.000Z' }
  );
  assert.deepEqual(merged, {
    firstSentAt: '2026-12-06T10:00:00.000Z',
    dismissedAt: '2026-12-08T10:00:00.000Z',
  });
  assert.deepEqual(g.mergeFirstEstimateGuideState(), {});
  assert.deepEqual(g.readFirstEstimateGuideState('junk'), {});
  assert.deepEqual(g.readFirstEstimateGuideState({ firstEstimateGuide: 'junk' }), {});
});

test('step progress: client → line items → send', () => {
  const empty = g.guideProgress({ clientName: '', emails: [''], phones: [''], items: [{ description: '', total: 0 }] });
  assert.deepEqual(empty, { clientDone: false, itemsDone: false, current: 'client' });

  // Name alone isn't enough: we need somewhere to send it
  assert.equal(g.guideProgress({ clientName: 'Pat', emails: [''], phones: [''], items: [] }).clientDone, false);
  assert.equal(g.guideProgress({ clientName: 'Pat', emails: ['bad@'], phones: ['555'], items: [] }).clientDone, false);
  assert.equal(g.guideProgress({ clientName: 'Pat', emails: ['p@x.co'], phones: [''], items: [] }).clientDone, true);
  assert.equal(g.guideProgress({ clientName: 'Pat', emails: [''], phones: ['(555) 123-4567'], items: [] }).clientDone, true);

  const withClient = { clientName: 'Pat', emails: ['p@x.co'], phones: [''] };
  assert.equal(g.guideProgress({ ...withClient, items: [{ description: 'Tile', total: 0 }] }).current, 'items');
  assert.equal(g.guideProgress({ ...withClient, items: [{ description: '', total: 500 }] }).current, 'items');
  assert.equal(g.guideProgress({ ...withClient, items: [{ description: 'Tile', total: 500 }] }).current, 'send');
  // price × qty when total not computed yet
  assert.equal(g.guideProgress({ ...withClient, items: [{ description: 'Tile', price: 25, qty: 4 }] }).itemsDone, true);
  // Items done but client missing → still step 1
  assert.equal(g.guideProgress({ clientName: '', emails: [], phones: [], items: [{ description: 'Tile', total: 5 }] }).current, 'client');
});

test('only a confirmed email or text counts as the first send', () => {
  assert.equal(g.sendResponseDelivered({ emailsSent: ['a@b.co'] }), true);
  assert.equal(g.sendResponseDelivered({ smsSent: ['+1555'] }), true);
  assert.equal(g.sendResponseDelivered({ emailsSent: [], smsSent: [], errors: ['x'] }), false);
  assert.equal(g.sendResponseDelivered(null), false);
});

test('sample job: editable lines, qty 1, totals match, labelled as sample', () => {
  const lines = g.sampleJobLineItems(1000);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => l.id), [1000, 1001, 1002]);
  for (const l of lines) {
    assert.equal(l.qty, 1);
    assert.equal(l.total, l.price);
    assert.ok(l.price > 0);
    assert.match(l.description, /sample/i);
  }
});

test('guide copy: no "PDF", no promo counts, no post-trial promises', () => {
  const copy = src('components/FirstEstimateGuide.tsx') + src('lib/first-estimate-guide.ts');
  assert.doesNotMatch(copy, /\bPDF\b/);
  assert.doesNotMatch(copy, /\bpromo\b|spots? left|\d+ (users|contractors) (have|already)/i);
  assert.doesNotMatch(copy, /after (your|the) trial|free forever|trial ends/i);
});

test('wiring: dashboard card, editor steps, send tip, first-send mark, settings merge', () => {
  const page = src('app/page.tsx');
  assert.match(page, /<FirstEstimateGuideCard/);
  assert.match(page, /<FirstEstimateGuideSteps/);
  assert.match(page, /<FirstEstimateGuideSendTip/);
  assert.match(page, /sendResponseDelivered\(json\)\) void recordFirstGuideMark\('firstSentAt'\)/);
  assert.match(page, /setFirstGuideDocsStore\(\{ ws: workspaceUserId, docs: summarizeDocsForGuide\(rows, archives\) \}\)/);
  // Profile saves keep the marks
  assert.match(page, /\[FIRST_ESTIMATE_GUIDE_PROFILE_KEY\]: mergeFirstEstimateGuideState\(/);
  // Guide write is update-only (never creates a SETTINGS row) and skipped for crew
  assert.match(page, /\.update\(\{ profile: \{ \.\.\.existing, \[FIRST_ESTIMATE_GUIDE_PROFILE_KEY\]: merged \} \}\)/);
  assert.match(page, /isCrew: !!currentCrew \|\| !crewResolved/);
  assert.match(page, /id="first-guide-client"/);
  assert.match(page, /id="first-guide-items"/);
});
