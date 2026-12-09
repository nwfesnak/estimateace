// Deleted / converted estimates must not be approvable from the client link.
// Covers GET /api/client/document (page data) and POST /api/client/approve (server refusal).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();
const cache = new Map();

function loadTsModule(relPath, mocks = {}) {
  const full = path.join(root, relPath);
  const cacheKey = path.resolve(full);
  if (cache.has(cacheKey)) return cache.get(cacheKey).exports;
  const transpiled = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  cache.set(cacheKey, mod);
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    const dir = path.dirname(full);
    const resolved = [];
    if (spec.startsWith('@/')) {
      const t = spec.slice(2);
      resolved.push(path.join(root, t + '.ts'), path.join(root, t + '.tsx'), path.join(root, t, 'index.ts'));
    } else if (spec.startsWith('.')) {
      resolved.push(path.join(dir, spec + '.ts'), path.join(dir, spec + '.tsx'), path.join(dir, spec, 'index.ts'));
    }
    for (const c of resolved) if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), mocks);
    return require(spec);
  };
  new Function('require', 'module', 'exports', transpiled)(localRequire, mod, mod.exports);
  return mod.exports;
}

const OWNER = 'owner-1';
const EST = 'EST-4BCF4C-0270';
const INV = 'INV-4BCF4C-0270';
const MSG = 'This estimate is no longer available. Reply to the estimate email to reach your contractor.';

function estRow(extra = {}) {
  return {
    id: EST,
    user_id: OWNER,
    invoiceNumber: EST,
    documentType: 'estimate',
    jobName: 'TEST Nathan (delete me)',
    items: [{ id: 1, qty: 1, price: 1, total: 1, description: 'Test' }],
    amountPaid: 0,
    profile: {},
    ...extra,
  };
}

/** In-memory Supabase: read-only queries only; records any write attempt. */
function makeAdmin(tables) {
  const writes = [];
  const admin = {
    writes,
    storage: {
      from: () => ({
        createSignedUrl: async () => ({ data: null }),
        createSignedUrls: async () => ({ data: [] }),
      }),
    },
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
    from(table) {
      const filters = [];
      const rows = () => tables[table] || [];
      const match = () => rows().filter((r) => filters.every(([c, v]) => String(r[c]) === String(v)));
      const q = {
        select: () => q,
        eq: (c, v) => (filters.push([c, v]), q),
        order: () => q,
        limit: () => q,
        maybeSingle: async () => {
          if (!(table in tables)) return { data: null, error: { message: 'relation does not exist' } };
          return { data: match()[0] ? structuredClone(match()[0]) : null, error: null };
        },
        update: (patch) => {
          writes.push({ table, op: 'update', patch });
          const u = {
            eq: (c, v) => (filters.push([c, v]), u),
            then: (res) => {
              for (const r of match()) Object.assign(r, structuredClone(patch));
              return Promise.resolve({ data: null, error: null }).then(res);
            },
          };
          return u;
        },
      };
      return q;
    },
  };
  return admin;
}

function loadRoutes(tables, typ = 'estimate', inv = EST) {
  cache.clear();
  const admin = makeAdmin(tables);
  const mocks = {
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/client-action-token': {
      verifyClientActionToken: (t) =>
        t === 'good' ? { ok: true, payload: { uid: OWNER, inv, typ } } : { ok: false, error: 'Invalid link' },
    },
    '@/lib/job-payments': { ensureConnectReady: async () => ({ ready: false }) },
    'next/server': { NextResponse: { json: (data, init) => ({ status: init?.status ?? 200, data }) } },
  };
  return {
    admin,
    document: loadTsModule('app/api/client/document/route.ts', mocks),
    approve: loadTsModule('app/api/client/approve/route.ts', mocks),
  };
}

const getReq = () => ({ nextUrl: new URL('https://app.example/api/client/document?token=good') });
const postReq = (body = { token: 'good' }) => ({
  json: async () => body,
  nextUrl: new URL('https://app.example/api/client/approve'),
});

test('convertedInvoiceIdFor: EST-x -> INV-x', () => {
  const lib = loadTsModule('lib/client-estimate-availability.ts');
  assert.equal(lib.convertedInvoiceIdFor(EST), INV);
  assert.equal(lib.convertedInvoiceIdFor('EST123'), 'INV123');
  assert.equal(lib.convertedInvoiceIdFor('INV-1'), null);
});

test('deleted estimate: document → 410 unavailable, approve → 410 and no write', async () => {
  const { document, approve, admin } = loadRoutes({ estimates: [], 'archive-est': [] });
  const d = await document.GET(getReq());
  assert.equal(d.status, 410);
  assert.equal(d.data.unavailable, true);
  assert.equal(d.data.reason, 'deleted');
  assert.equal(d.data.error, MSG);
  assert.equal(d.data.grandTotal, undefined, 'no $0 shell payload');

  const a = await approve.POST(postReq());
  assert.equal(a.status, 410);
  assert.equal(a.data.unavailable, true);
  assert.equal(a.data.error, MSG);
  assert.equal(admin.writes.length, 0);
});

test('converted estimate (INV twin in estimates): document → 410 converted, approve → 410', async () => {
  const invoice = estRow({ id: INV, invoiceNumber: INV, documentType: 'invoice' });
  const { document, approve, admin } = loadRoutes({ estimates: [invoice], 'archive-est': [] });
  const d = await document.GET(getReq());
  assert.equal(d.status, 410);
  assert.equal(d.data.reason, 'converted');
  const a = await approve.POST(postReq());
  assert.equal(a.status, 410);
  assert.equal(a.data.reason, 'converted');
  assert.equal(admin.writes.length, 0);
});

test('converted estimate whose invoice was archived: 410 converted', async () => {
  const invoice = estRow({ id: INV, invoiceNumber: INV, documentType: 'invoice' });
  const { document, approve } = loadRoutes({ estimates: [], 'archive-est': [invoice] });
  assert.equal((await document.GET(getReq())).data.reason, 'converted');
  assert.equal((await approve.POST(postReq())).status, 410);
});

test('archived estimate: 410 unavailable', async () => {
  const { document, approve } = loadRoutes({ estimates: [], 'archive-est': [estRow()] });
  const d = await document.GET(getReq());
  assert.equal(d.status, 410);
  assert.equal(d.data.unavailable, true);
  assert.equal((await approve.POST(postReq())).status, 410);
});

test('same id flipped to invoice in place: 410 converted', async () => {
  const { document, approve, admin } = loadRoutes({ estimates: [estRow({ documentType: 'invoice' })] });
  assert.equal((await document.GET(getReq())).data.reason, 'converted');
  assert.equal((await approve.POST(postReq())).status, 410);
  assert.equal(admin.writes.length, 0);
});

test('valid estimate unchanged: document → 200 with items, approve → 200 and saves approval', async () => {
  const { document, approve, admin } = loadRoutes({ estimates: [estRow()], 'archive-est': [] });
  const d = await document.GET(getReq());
  assert.equal(d.status, 200);
  assert.equal(d.data.fromDb, true);
  assert.equal(d.data.unavailable, undefined);
  assert.equal(d.data.documentType, 'estimate');
  assert.equal(d.data.invoiceNumber, EST);
  assert.equal(d.data.grandTotal, 1);
  assert.equal(d.data.items.length, 1);

  const a = await approve.POST(postReq());
  assert.equal(a.status, 200);
  assert.equal(a.data.approved, true);
  assert.equal(admin.writes.length >= 1, true);
});

test('invoice link (typ invoice) with missing row: keeps the old fallback shell, not 410', async () => {
  const { document } = loadRoutes({ estimates: [], 'archive-est': [] }, 'invoice', INV);
  const d = await document.GET(getReq());
  assert.equal(d.status, 200);
  assert.equal(d.data.fromDb, false);
});

test('invoice link (typ invoice) loads its invoice as before', async () => {
  const invoice = estRow({ id: INV, invoiceNumber: INV, documentType: 'invoice' });
  const { document } = loadRoutes({ estimates: [invoice], 'archive-est': [] }, 'invoice', INV);
  const d = await document.GET(getReq());
  assert.equal(d.status, 200);
  assert.equal(d.data.documentType, 'invoice');
});

test('approve page renders the "no longer available" screen without an Approve button', () => {
  const page = fs.readFileSync(path.join(root, 'app/client/approve/page.tsx'), 'utf8');
  assert.match(page, /if \(json\?\.unavailable\) setUnavailable\(true\);/);
  const start = page.indexOf('if (unavailable && !doc) {');
  const end = page.indexOf('if (error && !doc) {');
  assert.ok(start > 0 && end > start);
  const block = page.slice(start, end);
  assert.match(block, /This estimate is no longer available\./);
  assert.match(block, /Reply to the estimate email to reach your contractor\./);
  assert.doesNotMatch(block, /Approve estimate/);
  assert.doesNotMatch(block, /Grand total/);
});
