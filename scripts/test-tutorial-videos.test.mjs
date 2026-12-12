// Run: npm run test:tutorial-videos — built-in Profile tab tutorial catalog (long-form tutorials).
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

const { TUTORIAL_VIDEOS, TUTORIAL_SECTIONS, TUTORIAL_PLAYLIST_URL, tutorialVideoUrlKey } =
  loadTsModule('lib/tutorial-videos.ts');
const src = (p) => readFileSync(path.join(root, p), 'utf8');

// [section, [[number, exact YouTube title, url], ...]] in watch order.
const EXPECTED_SECTIONS = [
  [
    "Dashboard",
    [
      [
        1,
        "EstimateAce Tutorial 1: Dashboard Walkthrough",
        "https://youtu.be/TMFlCe29sh8"
      ]
    ]
  ],
  [
    "New Estimate",
    [
      [
        2,
        "EstimateAce Tutorial 2: New Estimate Part 1, Header and Client",
        "https://youtu.be/hCRRkJeMANE"
      ],
      [
        3,
        "EstimateAce Tutorial 3: New Estimate Part 2, Line Items",
        "https://youtu.be/xGc1Luu9FxY"
      ],
      [
        4,
        "EstimateAce Tutorial 4: New Estimate Part 3, Totals and Buttons",
        "https://youtu.be/lCksKQg38qM"
      ],
      [
        5,
        "EstimateAce Tutorial 5: New Estimate Part 4, Photos and Terms",
        "https://youtu.be/cwcnKUrlSK4"
      ]
    ]
  ],
  [
    "Estimates",
    [
      [
        6,
        "EstimateAce Tutorial 6: Estimates List",
        "https://youtu.be/2mSdmVICOqY"
      ]
    ]
  ],
  [
    "Calendar",
    [
      [
        7,
        "EstimateAce Tutorial 7: Calendar Part 1, Scheduling Appointments",
        "https://youtu.be/atPYW90umsc"
      ],
      [
        8,
        "EstimateAce Tutorial 8: Calendar Part 2, Managing Appointments",
        "https://youtu.be/gKkQ5XsxetM"
      ]
    ]
  ],
  [
    "Reports",
    [
      [
        9,
        "EstimateAce Tutorial 9: Reports Part 1, Profit",
        "https://youtu.be/1EQXtmyYoZo"
      ],
      [
        10,
        "EstimateAce Tutorial 10: Reports Part 2, Invoices, Archives and Recurring",
        "https://youtu.be/XH4Mv9YzyLU"
      ],
      [
        11,
        "EstimateAce Tutorial 11: Reports Part 3, Tax",
        "https://youtu.be/Eq2VRE4GfQY"
      ]
    ]
  ],
  [
    "Profile",
    [
      [
        12,
        "EstimateAce Tutorial 12: Profile Part 1",
        "https://youtu.be/XQDxBknVDUU"
      ],
      [
        13,
        "EstimateAce Tutorial 13: Profile Part 2",
        "https://youtu.be/AWLhpGgKxcY"
      ],
      [
        14,
        "EstimateAce Tutorial 14: Profile Part 3",
        "https://youtu.be/KAk8mNavnOg"
      ],
      [
        15,
        "EstimateAce Tutorial 15: Profile Part 4, Client Payments",
        "https://youtu.be/vnHHeP94G8Q"
      ],
      [
        16,
        "EstimateAce Tutorial 16: Profile Part 5",
        "https://youtu.be/m9KXthu24NY"
      ]
    ]
  ],
  [
    "Recurring Charges",
    [
      [
        17,
        "EstimateAce Tutorial 17: Recurring Charges Part 1, Setup",
        "https://youtu.be/ldjrrrc2pUw"
      ],
      [
        18,
        "EstimateAce Tutorial 18: Recurring Charges Part 2, Managing Plans",
        "https://youtu.be/LHZnoOAp2os"
      ]
    ]
  ],
  [
    "Crew",
    [
      [
        19,
        "EstimateAce Tutorial 19: Crew Members Part 1, Adding Crew and Login",
        "https://youtu.be/ok1uBUKJcIo"
      ],
      [
        20,
        "EstimateAce Tutorial 20: Crew Members Part 2, Permissions and Removing Crew",
        "https://youtu.be/23YX7E7vAag"
      ]
    ]
  ]
];
const EXPECTED = EXPECTED_SECTIONS.flatMap(([, videos]) => videos);

test('catalog has the 20 long-form tutorials grouped by app section in watch order', () => {
  assert.equal(TUTORIAL_VIDEOS.length, 20);
  assert.equal(EXPECTED.length, 20);
  assert.deepEqual(
    TUTORIAL_SECTIONS.map((section) => section.title),
    EXPECTED_SECTIONS.map(([title]) => title)
  );
  TUTORIAL_SECTIONS.forEach((section, index) => {
    assert.deepEqual(
      section.videos.map((video) => [video.number, video.title, video.url]),
      EXPECTED_SECTIONS[index][1],
      `section ${section.title}`
    );
  });
  assert.deepEqual(
    TUTORIAL_VIDEOS.map((video) => video.number),
    Array.from({ length: 20 }, (_, i) => i + 1)
  );

  const titles = new Set();
  const urls = new Set();
  const keys = new Set();
  TUTORIAL_VIDEOS.forEach((video, index) => {
    const [number, title, url] = EXPECTED[index];
    assert.equal(video.number, number, `number at index ${index}`);
    assert.equal(video.title, title, `title at index ${index}`);
    assert.equal(video.url, url, `url at index ${index}`);
    assert.match(video.title, new RegExp(`^EstimateAce Tutorial ${number}: `));

    const parsed = new URL(video.url);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.hostname, 'youtu.be');
    assert.match(parsed.pathname, /^\/[\w-]{11}$/, `valid 11-char id for ${video.title}`);

    assert.equal(titles.has(video.title), false, `duplicate title: ${video.title}`);
    assert.equal(urls.has(video.url), false, `duplicate url: ${video.url}`);
    const key = tutorialVideoUrlKey(video.url);
    assert.equal(keys.has(key), false, `duplicate url key: ${key}`);
    titles.add(video.title);
    urls.add(video.url);
    keys.add(key);
  });
});

test('no built-in tutorial, playlist link, catalog file, or panel points at a YouTube Short', () => {
  for (const video of TUTORIAL_VIDEOS) {
    assert.doesNotMatch(video.url, /\/shorts\//i, `shorts url: ${video.url}`);
  }
  assert.doesNotMatch(TUTORIAL_PLAYLIST_URL, /\/shorts\//i);
  assert.doesNotMatch(src('lib/tutorial-videos.ts'), /\/shorts\//i);
  assert.doesNotMatch(src('components/VideoTutorialsPanel.tsx'), /\/shorts\//i);
});

test('playlist link is the full EstimateAce Tutorials playlist', () => {
  assert.equal(TUTORIAL_PLAYLIST_URL, 'https://www.youtube.com/playlist?list=PLYeS4MSVJuuc');
  const panel = src('components/VideoTutorialsPanel.tsx');
  assert.match(panel, /data-testid="tutorial-playlist-link"/);
  assert.match(panel, /Watch the full playlist/);
});

test('www and bare youtube hosts share a de-dupe key', () => {
  assert.equal(
    tutorialVideoUrlKey('https://youtube.com/watch?v=TMFlCe29sh8'),
    tutorialVideoUrlKey('https://www.youtube.com/watch?v=TMFlCe29sh8/')
  );
});

test('Videos section lists sections of catalog titles as external hyperlinks and opens them outside the native WebView', () => {
  const panel = src('components/VideoTutorialsPanel.tsx');
  assert.match(panel, /from '@\/lib\/tutorial-videos'/);
  assert.match(panel, /TUTORIAL_SECTIONS\.map/);
  assert.match(panel, /section\.videos\.map/);
  assert.match(panel, /data-testid="tutorial-section"/);
  assert.match(panel, /target="_blank"/);
  assert.match(panel, /rel="noopener noreferrer"/);
  assert.match(panel, /isNativeApp\(\)/);
  assert.match(panel, /openExternalUrl/);
  assert.match(panel, /data-testid="tutorial-video-list"/);
  assert.match(panel, /aspect-video/, 'thumbnails stay 16:9');
  assert.doesNotMatch(panel, /Short videos from EstimateAce/);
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

test('every built-in tutorial video resolves to a YouTube thumbnail URL', () => {
  const { tutorialThumbnailUrl } = loadTsModule('lib/platform-tutorials.ts');
  for (const video of TUTORIAL_VIDEOS) {
    const id = new URL(video.url).pathname.split('/').filter(Boolean)[0];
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
