// Run: node --test scripts/test-job-render-placement.test.mjs
// Site Photos vs AI rendering photos stay separate, and renderings are placed on a line item
// or in the "AI Rendering Photos" section with the disclaimer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': root } });
const P = await jiti.import(path.join(root, 'lib/job-render-placement.ts'));
const M = await jiti.import(path.join(root, 'lib/client-media.ts'));
const S = await jiti.import(path.join(root, 'lib/document-sync.ts'));
const B = await jiti.import(path.join(root, 'lib/blank-estimate.ts'));
const E = await jiti.import(path.join(root, 'lib/email-line-photos.ts'));
const src = (p) => readFileSync(path.join(root, p), 'utf8');
const page = src('app/page.tsx');

const UID = '11111111-1111-1111-1111-111111111111';
const site = (n) => `${UID}/photo/${n}.jpg`;
const rsrc = (n) => `${UID}/render/source-${n}-abc.jpg`;
const rres = (n) => `${UID}/render/result-${n}-abc.png`;

function sliceAfter(s, needle, len = 2500) {
  const i = s.indexOf(needle);
  assert.notEqual(i, -1, `missing ${needle}`);
  return s.slice(i, i + len);
}

// ---------- separation ----------

test('copy: section title and disclaimer', () => {
  assert.equal(P.AI_RENDERING_SECTION_TITLE, 'AI Rendering Photos');
  assert.equal(P.AI_RENDERING_DISCLAIMER, 'This is only an AI rendering. Final results may vary.');
});

test('isRenderMediaPath: rendering uploads / results only, also inside signed URLs', () => {
  assert.equal(P.isRenderMediaPath(rsrc(1)), true);
  assert.equal(P.isRenderMediaPath(rres(1)), true);
  assert.equal(
    P.isRenderMediaPath(`https://x.supabase.co/storage/v1/object/sign/media/${UID}/render/source-9.jpg?token=t`),
    true
  );
  assert.equal(P.isRenderMediaPath(`https://x.supabase.co/storage/v1/object/sign/media/${UID}%2Frender%2Fsource-9.jpg`), true);
  for (const p of [site(1), `${UID}/line-photo/a.jpg`, `${UID}/photos/render.jpg`, `${UID}/render-notes/source-1.jpg`, '', null, 7]) {
    assert.equal(P.isRenderMediaPath(p), false, String(p));
  }
});

test('splitRenderPhotos: older saves that mixed rendering uploads into photoUrls are split, nothing lost', () => {
  const photoUrls = [site(1), rsrc(1), site(2), rsrc(2), site(1)];
  const out = P.splitRenderPhotos(photoUrls, [rsrc(0), rsrc(1)]);
  assert.deepEqual(out.sitePhotos, [site(1), site(2)]);
  assert.deepEqual(out.renderPhotos, [rsrc(0), rsrc(1), rsrc(2)]);
  // Every original ref is still in one of the two lists.
  for (const p of photoUrls) assert.ok(out.sitePhotos.includes(p) || out.renderPhotos.includes(p), p);
  assert.deepEqual(P.splitRenderPhotos(undefined, undefined), { sitePhotos: [], renderPhotos: [] });
  assert.deepEqual(P.sitePhotosOnly([rsrc(1), site(3)]), [site(3)]);
});

test('editor: uploading in the rendering section never touches Site Photos', () => {
  const upload = sliceAfter(page, 'const handleJobRenderSourceUpload = async', 2200);
  assert.doesNotMatch(upload, /setPhotoUrls/);
  assert.doesNotMatch(upload, /photoUrls: /);
  assert.match(upload, /uploadJobRenderBlob\(prepared\.blob, 'source'\)/);
  assert.match(upload, /saveToDB\(\{ jobRenderPhotos: next, quiet: true \}\)/);
});

test('editor: the rendering picker lists rendering photos, not Site Photos', () => {
  const ui = sliceAfter(page, 'data-testid="ai-rendering-generator"', 3000);
  assert.match(ui, /jobRenderPhotos\.map\(/);
  assert.doesNotMatch(ui, /photoUrls\.map\(/);
  assert.doesNotMatch(ui, /photoDisplayUrls/);
  // Removing a rendering photo never calls removeMedia('photo', …) on Site Photos.
  const remove = sliceAfter(page, 'const removeJobRenderPhoto = (path: string)', 900);
  assert.doesNotMatch(remove, /removeMedia\(/);
  assert.doesNotMatch(remove, /setPhotoUrls/);
});

test('editor: loading / merging a document splits rendering uploads out of Site Photos', () => {
  assert.match(page, /splitRenderPhotos\(est\.photoUrls \|\| \[\], est\.profile\?\._jobRenderPhotos\)/);
  assert.match(page, /splitRenderPhotos\(m\.photoUrls, m\.jobRenderPhotos\)/);
  assert.match(page, /_jobRenderPhotos: renderPhotosToSave/);
  assert.match(page, /_jobRenderPhotos: jobRenderPhotosRef\.current/);
  assert.match(page, /_jobRenderPhotos: overrides\?\.jobRenderPhotos \?\? jobRenderPhotosRef\.current/);
  assert.doesNotMatch(page, /Also keep it in Site Photos/);
});

test('editor: generate reuses /api/job-render (same allowance checks), one request per selected photo', () => {
  const gen = sliceAfter(page, 'const generateJobRendering = async () => {', 6500);
  assert.match(gen, /for \(const sourcePath of sources\)/);
  assert.match(gen, /fetch\('\/api\/job-render', \{\s*method: 'POST'/);
  assert.match(gen, /placement: 'unplaced'/);
  assert.match(gen, /renderPhotosToGenerate\(jobRenderSelectedPaths, jobRenderPhotosRef\.current\)/);
});

test('renderPhotosToGenerate: only listed photos, no duplicates, capped', () => {
  const avail = [rsrc(1), rsrc(2), rsrc(3), rsrc(4), rsrc(5), rsrc(6)];
  assert.deepEqual(P.renderPhotosToGenerate([rsrc(2), site(1), rsrc(2)], avail), [rsrc(2)]);
  assert.equal(P.renderPhotosToGenerate(avail, avail).length, P.MAX_RENDER_PHOTOS_PER_GENERATE);
});

test('document sync three-way merges _jobRenderPhotos', () => {
  const base = { profile: { _jobRenderPhotos: [rsrc(1)] } };
  const local = { profile: { _jobRenderPhotos: [rsrc(1), rsrc(2)] } };
  const remote = { profile: { _jobRenderPhotos: [rsrc(1), rsrc(3)] } };
  const m = S.mergeDocumentMedia(base, local, remote);
  assert.deepEqual(m.jobRenderPhotos, [rsrc(1), rsrc(2), rsrc(3)]);
  const applied = S.applyMergedMedia({ profile: { company: 'X' } }, m);
  assert.deepEqual(applied.profile._jobRenderPhotos, [rsrc(1), rsrc(2), rsrc(3)]);
});

test('a document with only rendering photos is not discarded as blank', () => {
  assert.equal(B.hasMeaningfulEstimateInput({ items: [], profile: { _jobRenderPhotos: [rsrc(1)] } }), true);
  assert.equal(B.hasMeaningfulEstimateInput({ items: [], profile: { _jobRenderPhotos: [] } }), false);
});

// ---------- placement ----------

const R = (over) => ({ id: 'r', resultPath: rres(1), sourcePath: rsrc(1), status: 'ready', ...over });

test('renderingPlacement: older saves (no field) stay in the section; dead line → unplaced', () => {
  assert.equal(P.renderingPlacement(R({})), 'section');
  assert.equal(P.renderingPlacement(R({ placement: 'section' })), 'section');
  assert.equal(P.renderingPlacement(R({ placement: 'unplaced' })), 'unplaced');
  assert.equal(P.renderingPlacement(R({ placement: 'line', lineItemId: 5 }), [5, 6]), 'line');
  assert.equal(P.renderingPlacement(R({ placement: 'line', lineItemId: '5' }), [5]), 'line');
  assert.equal(P.renderingPlacement(R({ placement: 'line', lineItemId: 9 }), [5]), 'unplaced');
  assert.equal(P.renderingPlacement(R({ placement: 'line', lineItemId: null })), 'unplaced');
});

test('section / line / placed lists skip errors, missing results and unplaced renderings', () => {
  const list = [
    R({ id: 'legacy' }),
    R({ id: 'sec', placement: 'section' }),
    R({ id: 'line5', placement: 'line', lineItemId: 5 }),
    R({ id: 'line9', placement: 'line', lineItemId: 9 }),
    R({ id: 'new', placement: 'unplaced' }),
    R({ id: 'err', placement: 'section', status: 'error' }),
    R({ id: 'noimg', placement: 'section', resultPath: '' }),
  ];
  const ids = (l) => l.map((r) => r.id);
  assert.deepEqual(ids(P.sectionRenderings(list, [5])), ['legacy', 'sec']);
  assert.deepEqual(ids(P.lineRenderings(list, 5)), ['line5']);
  assert.deepEqual(ids(P.lineRenderings(list, '5')), ['line5']);
  assert.deepEqual(ids(P.lineRenderings(list, null)), []);
  assert.deepEqual(ids(P.placedRenderings(list, [5])), ['legacy', 'sec', 'line5']);
});

test('placeRendering: line must exist, section / unplaced always allowed, returns a new list', () => {
  const list = [R({ id: 'a', placement: 'unplaced' }), R({ id: 'b', placement: 'section' })];
  const bad = P.placeRendering(list, 'a', { kind: 'line', lineItemId: 99 }, [1, 2]);
  assert.equal(bad, list, 'unknown line → unchanged (same reference)');
  assert.equal(P.placeRendering(list, 'zzz', { kind: 'section' }, []), list);
  const onLine = P.placeRendering(list, 'a', { kind: 'line', lineItemId: '2' }, [1, 2]);
  assert.notEqual(onLine, list);
  assert.deepEqual([onLine[0].placement, onLine[0].lineItemId], ['line', 2], 'numeric line id kept numeric');
  assert.equal(onLine[1], list[1], 'other renderings untouched');
  const sec = P.placeRendering(onLine, 'a', { kind: 'section' }, [1, 2]);
  assert.equal(sec[0].placement, 'section');
  const back = P.placeRendering(sec, 'a', { kind: 'unplaced' }, [1, 2]);
  assert.equal(back[0].placement, 'unplaced');
  assert.equal(list[0].placement, 'unplaced', 'input not mutated');
});

// ---------- customer page / email ----------

test('customer page: rendering uploads are not site photos; placement decides where renderings show', () => {
  const row = {
    id: 'EST-1',
    user_id: UID,
    photoUrls: [site(1), rsrc(1)],
    items: [{ id: 101, description: 'Roof' }, { id: 102, description: 'Gutters' }],
    profile: {
      _jobRenderPhotos: [rsrc(2)],
      _jobRenderings: [
        { id: 'legacy', sourcePath: site(1), resultPath: rres(1), lineDescription: 'Old' },
        { id: 'sec', sourcePath: rsrc(2), resultPath: rres(2), placement: 'section' },
        { id: 'line', sourcePath: rsrc(2), resultPath: rres(3), placement: 'line', lineItemId: 102 },
        { id: 'gone', sourcePath: rsrc(2), resultPath: rres(4), placement: 'line', lineItemId: 999 },
        { id: 'new', sourcePath: rsrc(2), resultPath: rres(5), placement: 'unplaced' },
      ],
    },
  };
  const plan = M.planClientMedia(row, UID, {});
  assert.deepEqual(plan.photos, [site(1)]);
  assert.deepEqual(
    plan.renderings.map((r) => [r.afterPath, r.placement, r.lineId]),
    [
      [rres(1), 'section', null],
      [rres(2), 'section', null],
      [rres(3), 'line', '102'],
    ]
  );
});

test('customer page component: section filters out line renderings; line strip shows the disclaimer', () => {
  const c = src('components/ClientJobMedia.tsx');
  assert.match(c, /\.filter\(\(r\) => r\.placement !== 'line'\)/);
  const strip = sliceAfter(c, 'export function ClientLineRenderingStrip', 3500);
  assert.match(strip, /r\.placement === 'line'/);
  assert.match(strip, /\{AI_RENDERING_DISCLAIMER\}/);
  const approve = src('app/client/approve/page.tsx');
  assert.equal((approve.match(/<ClientLineRenderingStrip/g) || []).length, 3);
});

test('in-app document + send preview: AI Rendering Photos section and line renderings carry the disclaimer', () => {
  assert.match(page, /data-testid="doc-ai-rendering-section"[\s\S]{0,400}\{AI_RENDERING_SECTION_TITLE\}[\s\S]{0,400}\{AI_RENDERING_DISCLAIMER\}/);
  assert.match(page, /data-testid="send-ai-rendering-section"[\s\S]{0,400}\{AI_RENDERING_SECTION_TITLE\}[\s\S]{0,600}\{AI_RENDERING_DISCLAIMER\}/);
  assert.equal((page.match(/\{renderLineRenderingThumbs\(item, i \+ 1/g) || []).length, 2);
  const helper = sliceAfter(page, 'const renderLineRenderingThumbs =', 1800);
  assert.match(helper, /\{AI_RENDERING_DISCLAIMER\}/);
  assert.match(page, /sectionJobRenderings\.map\(/);
  // Only placed renderings are emailed / counted for sending.
  assert.match(page, /placedJobRenderings\.slice\(0, 12\)\.map\(/);
});

test('email block: AI Rendering Photos title + disclaimer, labeled per rendering', () => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = E.emailRenderingsBlockHtml(
    [{ lineDescription: 'New roof', notes: '', beforeUrl: '', afterUrl: 'https://x/y.png' }],
    esc,
    'https://app.estimateace.com/client/approve?t=1'
  );
  assert.match(html, /AI Rendering Photos/);
  assert.match(html, /This is only an AI rendering\. Final results may vary\./);
  assert.match(html, /New roof/);
});

test('UI copy says invoice, never PDF, in the new rendering UI', () => {
  const ui = sliceAfter(page, 'data-testid="ai-rendering-generator"', 9000);
  const place = sliceAfter(page, 'data-testid="ai-rendering-placement"', 4500);
  for (const chunk of [ui, place, src('lib/job-render-placement.ts')]) {
    const visible = chunk.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(visible, /\bPDF\b/);
  }
  assert.match(place, /estimate \/ invoice/);
});
