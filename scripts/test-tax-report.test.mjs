// Reports → Tax tab: cash-basis net taxable profit, quarterly summary and CSV labels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, moduleCache = new Map()) {
  const full = path.join(root, relPath);
  if (moduleCache.has(full)) return moduleCache.get(full).exports;
  const src = fs.readFileSync(full, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  moduleCache.set(full, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/') || spec.startsWith('.')) {
      const target = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(full), spec);
      for (const c of [target + '.ts', target + '.tsx', path.join(target, 'index.ts')]) {
        if (fs.existsSync(c)) return loadTsModule(path.relative(root, c), moduleCache);
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', out)(localRequire, mod, mod.exports);
  return mod.exports;
}

const tax = loadTsModule('lib/tax-report.ts');
const totalOf = (d) => Number(d.grandTotal) || 0;

const chen = {
  id: 'INV-CHEN', invoiceNumber: 'INV-CHEN', documentType: 'invoice', date: '2026-11-10',
  grandTotal: 1647.8, amountPaid: 1540.0, paymentStatus: 'paid', taxAmount: 0, receiptDetails: [],
};

const fixture = {
  saved: [
    // Q1: partially paid open invoice (deposit), with receipts
    { id: 'INV-Q1', documentType: 'invoice', date: '2026-02-03', grandTotal: 1000, amountPaid: 250, paymentStatus: 'pending', taxAmount: 70, receiptDetails: [{ amount: 100 }] },
    // Q1: unpaid invoice, nothing received -> excluded
    { id: 'INV-UNPAID', documentType: 'invoice', date: '2026-03-01', grandTotal: 500, amountPaid: 0, paymentStatus: 'pending', taxAmount: 30 },
    // Estimate with a deposit is not an invoice -> excluded
    { id: 'EST-DEP', documentType: 'estimate', date: '2026-03-05', grandTotal: 800, amountPaid: 400, paymentStatus: 'pending' },
    // Copy of an archived invoice still in the active list -> counted once
    { ...chen, amountPaid: 100 },
  ],
  archives: [
    chen, // Q4: Chen invoice, total 1647.80, paid 1540.00
    // Q2: fully paid legacy row with no amountPaid recorded -> falls back to total; labor 50
    { id: 'INV-Q2', documentType: 'invoice', date: '2026-05-20', grandTotal: 600, amountPaid: 0, paymentStatus: 'paid', taxAmount: 40, receiptDetails: [{ amount: 150 }], laborAmount: 50 },
    // Q3: paid in full with receipts
    { id: 'INV-Q3', documentType: 'invoice', date: '2026-08-15', grandTotal: 300, amountPaid: 300, paymentStatus: 'paid', taxAmount: 20, receiptDetails: [{ amount: 25 }, { amount: 10 }] },
    // Other year -> excluded
    { id: 'INV-OLD', documentType: 'invoice', date: '2025-11-10', grandTotal: 999, amountPaid: 999, paymentStatus: 'paid' },
  ],
};

const report = tax.buildTaxReport(fixture.saved, fixture.archives, 2026, totalOf);
const q = (n) => report.quarters[n - 1];

 test('quarters are labeled Q1..Q4', () => {
  assert.deepEqual(report.quarters.map((r) => r.quarter), ['Q1', 'Q2', 'Q3', 'Q4']);
});

test('Chen invoice: income is the $1540.00 paid, not the $1647.80 total', () => {
  assert.equal(q(4).income, 1540.0);
  assert.equal(q(4).netTaxable, 1540.0);
});

test('quarterly Net Taxable = income received − expenses − labor', () => {
  assert.equal(q(1).income, 250);
  assert.equal(q(1).expenses, 100);
  assert.equal(q(1).netTaxable, 150);
  assert.equal(q(2).income, 600); // legacy paid row, no amountPaid
  assert.equal(q(2).labor, 50);
  assert.equal(q(2).netTaxable, 400);
  assert.equal(q(3).expenses, 35);
  assert.equal(q(3).netTaxable, 265);
  for (const r of report.quarters) {
    assert.equal(r.netTaxable, Math.round((r.income - r.expenses - r.labor) * 100) / 100);
  }
});

test('sales tax collected is prorated by the paid share', () => {
  assert.equal(q(1).taxCollected, 17.5); // 70 * 250/1000
  assert.equal(q(2).taxCollected, 40);
  assert.equal(q(3).taxCollected, 20);
});

test('YTD card totals equal the sum of the quarters', () => {
  const sum = (k) => Math.round(report.quarters.reduce((s, r) => s + r[k], 0) * 100) / 100;
  assert.equal(report.totalIncome, sum('income'));
  assert.equal(report.totalIncome, 250 + 600 + 300 + 1540);
  assert.equal(report.totalSalesTaxCollected, sum('taxCollected'));
  assert.equal(report.totalTaxDeductibleReceipts, 285);
  assert.equal(report.netTaxableProfit, sum('netTaxable'));
  assert.equal(report.netTaxableProfit, 150 + 400 + 265 + 1540);
});

test('cash received rules', () => {
  assert.equal(tax.cashReceivedForInvoice({ amountPaid: 1540, paymentStatus: 'paid' }, 1647.8), 1540);
  assert.equal(tax.cashReceivedForInvoice({ amountPaid: 0, paymentStatus: 'paid' }, 600), 600);
  assert.equal(tax.cashReceivedForInvoice({ amountPaid: 0, paymentStatus: 'pending' }, 600), 0);
  assert.equal(tax.cashReceivedForInvoice({ amountPaid: 700, paymentStatus: 'paid' }, 600), 600); // capped at total
});

test('CSV uses Q1..Q4 (never QQ1) and net taxable matches the table', () => {
  const csv = tax.buildTaxReportCsv(report);
  assert.doesNotMatch(csv, /QQ\d/);
  const lines = csv.split('\n');
  assert.equal(lines[0], 'Quarter,Income Received,Sales Tax Collected,Deductible Expenses,Labor,Net Taxable Profit');
  assert.deepEqual(lines.slice(1, 5).map((l) => l.split(',')[0]), ['Q1', 'Q2', 'Q3', 'Q4']);
  assert.equal(lines[4], 'Q4,1540.00,0.00,0.00,0.00,1540.00');
  assert.match(csv, /Net Taxable Profit,2355\.00/);
});

test('page wires the tax report module and no longer builds QQ labels', () => {
  const page = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
  assert.match(page, /buildTaxReport\(savedEstimatesList, archivesList, currentYear, calculateGrandTotal\)/);
  assert.doesNotMatch(page, /Q\$\{q\.quarter\}/);
  assert.doesNotMatch(page, /q\.taxCollected - q\.expenses/);
});
