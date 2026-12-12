import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = process.cwd();
function loadTsModule(relPath) {
  const src = fs.readFileSync(path.join(root, relPath), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out)(() => ({}), mod, mod.exports);
  return mod.exports;
}

const {
  APPROVE_AND_SET_UP_CARD_LABEL,
  SET_UP_CARD_LABEL,
  approvalStepView,
  approveAndSetUpCard,
  isPlanApproved,
} = loadTsModule('lib/recurring-client-approval.ts');

function recorder(responses) {
  const calls = [];
  const call = async (action) => {
    calls.push(action);
    const r = responses[action];
    if (r instanceof Error) throw r;
    return r;
  };
  return { calls, call };
}

test('button label is "Approve and set up card"', () => {
  assert.equal(APPROVE_AND_SET_UP_CARD_LABEL, 'Approve and set up card');
  assert.equal(SET_UP_CARD_LABEL, 'Set up card');
});

test('one click records approval first, then opens card setup', async () => {
  const { calls, call } = recorder({
    approve: { ok: true, json: { ok: true } },
    checkout: { ok: true, json: { url: 'https://checkout.example/x' } },
  });
  const r = await approveAndSetUpCard({ alreadyApproved: false, call });
  assert.deepEqual(calls, ['approve', 'checkout']);
  assert.deepEqual(r, { kind: 'redirect', url: 'https://checkout.example/x', approvedNow: true });
});

test('approval failure does not open card setup', async () => {
  const { calls, call } = recorder({
    approve: { ok: false, json: { error: 'This plan was canceled. Contact your contractor.' } },
    checkout: { ok: true, json: { url: 'https://checkout.example/x' } },
  });
  const r = await approveAndSetUpCard({ alreadyApproved: false, call });
  assert.deepEqual(calls, ['approve']);
  assert.deepEqual(r, { kind: 'approval_failed', error: 'This plan was canceled. Contact your contractor.' });
});

test('network error during approval does not open card setup', async () => {
  const { calls, call } = recorder({ approve: new Error('offline'), checkout: { ok: true, json: { url: 'u' } } });
  const r = await approveAndSetUpCard({ alreadyApproved: false, call });
  assert.deepEqual(calls, ['approve']);
  assert.equal(r.kind, 'approval_failed');
});

test('card setup failure after approval keeps the approval recorded', async () => {
  const { calls, call } = recorder({
    approve: { ok: true, json: {} },
    checkout: { ok: false, json: { error: 'Card payments are not available for this contractor yet.' } },
  });
  const r = await approveAndSetUpCard({ alreadyApproved: false, call });
  assert.deepEqual(calls, ['approve', 'checkout']);
  assert.deepEqual(r, {
    kind: 'checkout_failed',
    error: 'Card payments are not available for this contractor yet.',
    approvedNow: true,
  });
});

test('already approved (returned after abandoning card setup) skips approve and only opens card setup', async () => {
  const { calls, call } = recorder({ checkout: { ok: true, json: { url: 'https://checkout.example/y' } } });
  const r = await approveAndSetUpCard({ alreadyApproved: true, call });
  assert.deepEqual(calls, ['checkout']);
  assert.equal(r.kind, 'redirect');
});

test('which button the approval step shows', () => {
  assert.equal(approvalStepView({ isApproved: false, isActive: false }), 'approve_and_set_up_card');
  assert.equal(approvalStepView({ isApproved: true, isActive: false }), 'set_up_card');
  assert.equal(approvalStepView({ isApproved: true, isActive: true }), 'active');
  assert.equal(isPlanApproved({ clientApprovedAt: '2026-12-01T00:00:00Z', status: 'approved' }), true);
  assert.equal(isPlanApproved({ status: 'link_sent' }), false);
  assert.equal(isPlanApproved({ status: 'past_due' }), true, 'a plan that went past due was approved');
  assert.equal(isPlanApproved({ status: 'link_sent' }, { subscribed: '1' }), true);
});

test('client page has one approval button and no separate "Approve recurring charges" button', () => {
  const page = fs.readFileSync(path.join(root, 'app/client/subscribe/page.tsx'), 'utf8');
  assert.ok(!page.includes('Approve recurring charges'));
  assert.ok(!page.includes('Approve &amp; set up card'));
  assert.ok(page.includes('APPROVE_AND_SET_UP_CARD_LABEL'));
  assert.ok(page.includes('inFlight.current'), 'double-click guard present');
  // Approval is recorded with the same API action as before
  assert.ok(page.includes("JSON.stringify({ token, action })"));
});
