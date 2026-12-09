// Run: npm run test:tutorial-videos — built-in Profile tab tutorial catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadTsModule(relPath, mocks = {}) {
  const full = path.join(root, relPath);
  const srcText = readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(srcText, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('@/')) {
      const target = spec.slice(2);
      const candidates = [
        path.join(root, target + '.ts'),
        path.join(root, target + '.tsx'),
        path.join(root, target, 'index.ts'),
      ];
      for (const c of candidates) {
        if (existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
      }
    }
    return require(spec);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const { TUTORIAL_VIDEOS, tutorialVideoUrlKey } = loadTsModule('lib/tutorial-videos.ts');
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const EXPECTED = [
  ['EstimateAce Dashboard Tour in 45 Seconds', 'https://youtube.com/shorts/XVE3O8CMKPw', 'Leads, active estimates, unpaid invoices, and year-to-date sales at a glance.'],
  ['EstimateAce Estimates Tab: Search & Manage Quotes', 'https://youtube.com/shorts/-TZKQlvcYn8', 'Search, open, approve, and archive active quotes.'],
  ["EstimateAce Invoices Tab: Collect What's Due", 'https://youtube.com/shorts/7OWgOuCD6kI', 'Send, collect, or convert open invoices back to an estimate.'],
  ['Start a New Estimate in EstimateAce', 'https://youtube.com/shorts/a6Sij1lE-gc', 'Customer details, line items, photos, and a running total.'],
  ['EstimateAce Reports: Profit, Tax & CSV', 'https://youtube.com/shorts/6Unca45yfkQ', 'Paid work, open invoices, archives, recurring plans, tax totals, and CSV export.'],
  ['Schedule Jobs on the EstimateAce Calendar', 'https://youtube.com/shorts/DXei2FdDGQ0', "Book a visit from an estimate and review the month's appointments."],
  ['EstimateAce Profile: Company, Billing & Payments', 'https://youtube.com/shorts/T7-I-wUBUtI', 'Company info, billing, crew, and customer payment methods.'],
  ['Build an AI Estimate from Job Photos', 'https://youtube.com/shorts/gGBBss66zqM', 'Upload photos and measurements, and AI drafts the line items.'],
  ['Add Line Items & Quick Lines in EstimateAce', 'https://youtube.com/shorts/bfbMQYh8Fpo', 'Add lines by hand, or use Quick Lines for repeat work.'],
  ['Send an Estimate & Get Customer Approval', 'https://youtube.com/shorts/EZOgXPuQPmo', 'Preview and send a quote, and the customer approves it from their phone.'],
  ['Convert an Estimate to an Invoice & Get Paid', 'https://youtube.com/shorts/-l6NTpYyLcs', 'Turn an approved estimate into an invoice with a payment page.'],
  ['Schedule a Job from an EstimateAce Quote', 'https://youtube.com/shorts/Sg3rACDfO4A', 'Schedule a visit from an estimate and save it to the calendar.'],
  ['Before & After AI Renderings in EstimateAce', 'https://youtube.com/shorts/PltGbhu1ctY', 'Link a site photo to a line and generate a before-and-after rendering.'],
  ['Collect a Deposit on Approved Estimates in EstimateAce', 'https://youtube.com/shorts/UdQUO_EMfwk', 'Set a default deposit, see it on approved estimates, and let customers pay it on their approval page.'],
  ['Set Up Stripe Connect to Get Paid by Card in EstimateAce', 'https://youtube.com/shorts/3obkzNHyKyQ', 'Connect Stripe so customers can pay invoices and deposits by card.'],
  ['Accept PayPal, Venmo, Zelle & Checks in EstimateAce', 'https://youtube.com/shorts/2qmELYKWfdY', 'Add your PayPal, Venmo, Zelle, and check details to the customer payment page.'],
  ['Set Up the EstimateAce AI Receptionist', 'https://youtube.com/shorts/itAeAxF3f50', 'Turn on the AI Receptionist to answer calls and capture new leads.'],
  ['Add Crew Members & Set Their Access in EstimateAce', 'https://youtube.com/shorts/ibL4ox7nAok', 'Invite crew members and choose which tabs each person can see.'],
  ['Set Up Recurring Payments in EstimateAce', 'https://youtube.com/shorts/NS-yu72bhw0', 'Set up recurring payments for repeat customers.'],
];

test('catalog has the 19 Estimate Instruction videos in order with unique https YouTube URLs', () => {
  assert.equal(TUTORIAL_VIDEOS.length, 19);
  assert.equal(TUTORIAL_VIDEOS.length, EXPECTED.length);

  const titles = new Set();
  const urls = new Set();
  const keys = new Set();

  TUTORIAL_VIDEOS.forEach((video, index) => {
    const [title, url, description] = EXPECTED[index];
    assert.equal(video.title, title, `title at index ${index}`);
    assert.equal(video.url, url, `url at index ${index}`);
    assert.equal(typeof video.description, 'string', `description missing at index ${index}`);
    assert.ok(video.description.trim().length > 0, `empty description at index ${index}`);
    assert.equal(video.description, description, `description at index ${index}`);

    const parsed = new URL(video.url);
    assert.equal(parsed.protocol, 'https:');
    assert.match(parsed.hostname, /^(www\.)?youtube\.com$/i);
    assert.match(parsed.pathname, /^\/shorts\/[\w-]{11}$/);

    assert.equal(titles.has(video.title), false, `duplicate title: ${video.title}`);
    assert.equal(urls.has(video.url), false, `duplicate url: ${video.url}`);
    const key = tutorialVideoUrlKey(video.url);
    assert.equal(keys.has(key), false, `duplicate url key: ${key}`);
    titles.add(video.title);
    urls.add(video.url);
    keys.add(key);
  });
});

test('recurring-payments video is listed last, now that it has a public URL', () => {
  const last = TUTORIAL_VIDEOS[TUTORIAL_VIDEOS.length - 1];
  assert.equal(last.title, 'Set Up Recurring Payments in EstimateAce');
  assert.equal(last.url, 'https://youtube.com/shorts/NS-yu72bhw0');
});

test('www and bare youtube hosts share a de-dupe key', () => {
  assert.equal(
    tutorialVideoUrlKey('https://youtube.com/shorts/XVE3O8CMKPw'),
    tutorialVideoUrlKey('https://www.youtube.com/shorts/XVE3O8CMKPw/')
  );
});

test('Videos section lists catalog titles as external hyperlinks and opens them outside the native WebView', () => {
  const panel = src('components/VideoTutorialsPanel.tsx');
  assert.match(panel, /from '@\/lib\/tutorial-videos'/);
  assert.match(panel, /TUTORIAL_VIDEOS/);
  assert.match(panel, /target="_blank"/);
  assert.match(panel, /rel="noopener noreferrer"/);
  assert.match(panel, /isNativeApp\(\)/);
  assert.match(panel, /openExternalUrl/);
  assert.match(panel, /data-testid="tutorial-video-list"/);
  assert.match(panel, /video\.description/);
  assert.match(panel, /text-sm text-gray-600/);
  assert.doesNotMatch(panel, /Set Up Recurring Payments in EstimateAce/);
});

test('deleted YouTube video ids never appear in the catalog or the panel', () => {
  // Split so the literal ids never appear in the repo (and a repo-wide search stays clean).
  const deletedIds = [['M-4g9', 'yhxRdg'], ['RAvoO', 'zVE0nU'], ['AXe0-', 'oBt5Oc'], ['Y0SnuD', '38_vg']].map((parts) => parts.join(''));
  const catalogSource = src('lib/tutorial-videos.ts');
  const panelSource = src('components/VideoTutorialsPanel.tsx');
  for (const id of deletedIds) {
    assert.equal(TUTORIAL_VIDEOS.some((video) => video.url.includes(id)), false, `deleted id in catalog: ${id}`);
    assert.equal(catalogSource.includes(id), false, `deleted id in lib/tutorial-videos.ts: ${id}`);
    assert.equal(panelSource.includes(id), false, `deleted id in panel: ${id}`);
  }
});

test('every built-in Shorts video resolves to a YouTube thumbnail URL', () => {
  const { tutorialThumbnailUrl } = loadTsModule('lib/platform-tutorials.ts');
  for (const video of TUTORIAL_VIDEOS) {
    const id = new URL(video.url).pathname.split('/').filter(Boolean)[1];
    assert.equal(
      tutorialThumbnailUrl(video.url),
      `https://img.youtube.com/vi/${id}/hqdefault.jpg`,
      `thumbnail for ${video.title}`
    );
  }
});

test('CSP img-src allows the tutorial thumbnail hosts (blank thumbnails fix)', async () => {
  const { tutorialThumbnailUrl } = loadTsModule('lib/platform-tutorials.ts');
  const { default: nextConfig } = await import('../next.config.mjs');
  const rules = await nextConfig.headers();
  const csp = rules
    .flatMap((rule) => rule.headers)
    .find((h) => h.key === 'Content-Security-Policy').value;
  const imgSrc = csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith('img-src '));
  assert.ok(imgSrc, 'img-src directive present');
  const allowed = imgSrc.split(/\s+/).slice(1);

  const thumbnailHosts = new Set(
    [
      ...TUTORIAL_VIDEOS.map((video) => tutorialThumbnailUrl(video.url)),
      tutorialThumbnailUrl('https://vimeo.com/123456789'),
    ]
      .filter(Boolean)
      .map((thumb) => new URL(thumb).origin)
  );
  assert.ok(thumbnailHosts.has('https://img.youtube.com'));
  for (const origin of thumbnailHosts) {
    assert.ok(allowed.includes(origin), `CSP img-src is missing ${origin}`);
  }
  assert.ok(allowed.includes('https://i.ytimg.com'), 'CSP img-src is missing https://i.ytimg.com');
});
