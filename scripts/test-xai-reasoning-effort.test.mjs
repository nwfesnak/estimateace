// Phase 0: grok-4.x call sites that used to inherit high reasoning now send low
// (or the Responses API equivalent), and user-facing errors stay friendly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const cfg = await jiti.import(path.join(root, 'lib/xai-config.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const FRIENDLY = 'Our AI helper is temporarily unavailable. Please try again in a few minutes.';

test('helpers: grok-4.x get low reasoning; other models omit the field', () => {
  assert.equal(cfg.reasoningEffortFor('grok-4.6'), 'low');
  assert.equal(cfg.reasoningEffortFor('grok-4.7'), 'low');
  assert.equal(cfg.XAI_UNAVAILABLE_USER_MESSAGE, FRIENDLY);
  assert.deepEqual(cfg.reasoningEffortFields('grok-4.6'), { reasoning_effort: 'low' });
  assert.deepEqual(cfg.reasoningEffortFields('grok-3'), {});
  assert.deepEqual(cfg.responsesReasoningFields('grok-4.7'), { reasoning: { effort: 'low' } });
  assert.deepEqual(cfg.responsesReasoningFields('grok-3'), {});
});

test('routes that previously inherited high reasoning now set low effort', () => {
  const chatSites = [
    'lib/analyze-job-image.ts',
    'lib/analyze-receipt-image.ts',
    'app/api/grok/route.ts',
    'app/api/marketing/chat/route.ts',
    'app/api/receptionist/route.ts',
    'lib/email-inbound.ts',
  ];
  for (const file of chatSites) {
    const text = src(file);
    assert.match(text, /reasoningEffortFields\(/, `${file} should spread reasoningEffortFields`);
    assert.match(text, /from '@\/lib\/xai-config'/, `${file} imports xai-config`);
  }
  const voice = src('lib/receptionist-voice-agent.ts');
  const voiceUses = voice.split('reasoningEffortFields(').length - 1;
  assert.equal(voiceUses, 2, 'voice agent should set reasoning on answer + summarize calls');

  const facts = src('lib/receptionist-website-facts.ts');
  assert.match(facts, /responsesReasoningFields\(/);
  assert.match(facts, /\/v1\/responses/);
});

test('already-low routes stay on their existing pattern (unchanged approach)', () => {
  const extractor = src('lib/quote-extractor.ts');
  assert.match(extractor, /reasoning_effort: 'low'/);
  assert.doesNotMatch(extractor, /reasoningEffortFields/);

  const photo = src('app/api/photo-estimate/route.ts');
  assert.match(photo, /reasoningEffortFor\(model\)/);
  assert.doesNotMatch(photo, /reasoningEffortFields/);

  const chat = src('lib/xai-chat.ts');
  assert.match(chat, /reasoningEffortFor/);
  assert.match(chat, /reasoning_effort: effort/);
});

test('/api/grok does not leak provider error text; logs the real error', () => {
  const grok = src('app/api/grok/route.ts');
  assert.doesNotMatch(grok, /xAI API Error:/);
  assert.match(grok, /XAI_UNAVAILABLE_USER_MESSAGE/);
  assert.match(grok, /console\.error\('grok xAI error:'/);
  assert.match(grok, /Could not generate improvement\. The model returned an empty response\./);
});

test('vision analyzers keep JSON parsers and log upstream errors', () => {
  const job = src('lib/analyze-job-image.ts');
  assert.match(job, /parseAnalysisJson\(/);
  assert.match(job, /console\.error\('analyze-job-image xAI error:'/);
  assert.match(job, /XAI_UNAVAILABLE_USER_MESSAGE/);
  assert.doesNotMatch(job, /Vision API error: \$\{errorText\}/);

  const receipt = src('lib/analyze-receipt-image.ts');
  assert.match(receipt, /parseScanJson\(/);
  assert.match(receipt, /console\.error\('analyze-receipt-image xAI error:'/);
  assert.doesNotMatch(receipt, /Receipt vision API error: \$\{errorText\}/);
});

test('voice agent and website-facts keep JSON / fact parsing', () => {
  const voice = src('lib/receptionist-voice-agent.ts');
  assert.match(voice, /parseAgentJson\(/);
  const facts = src('lib/receptionist-website-facts.ts');
  assert.match(facts, /cleanFacts\(/);
  assert.match(facts, /responseText\(/);
});
