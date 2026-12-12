/**
 * Reports → Tax tab calculations (cash basis).
 *
 * Definitions (see PR "Tax tab fixes"):
 * - Income received (cash basis): the amount actually recorded as paid on an
 *   invoice (amountPaid: deposits + partial + final payments). A paid invoice
 *   with no amountPaid recorded (legacy rows) falls back to its invoice total,
 *   the same rule Reports → Profit uses (paidAmountForReportInvoice).
 * - Sales tax collected: the invoice's sales tax, prorated by the share of the
 *   invoice that has been paid (paid / total).
 * - Deductible expenses: receipts attached to the invoice (receiptDetails).
 * - Labor: the invoice labor amount, subtracted exactly as the Net Taxable
 *   Profit card already did.
 * - Net taxable profit = income received − deductible expenses − labor
 *   (the same terms the Net Taxable Profit card used before, with income
 *   received in place of the full invoice total).
 *
 * Invoices count once even if a copy exists in both the active list and the
 * archive. Only invoices are counted (estimates with deposits are not invoices
 * yet). Quarters use the invoice date, as before.
 */
import { parseDateOnly } from '@/lib/local-date';

type DocLike = Record<string, unknown>;
export type TaxReportDoc = DocLike;

export type QuarterTaxRow = {
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
  /** Income received, cash basis (amount paid). */
  income: number;
  taxCollected: number;
  expenses: number;
  labor: number;
  /** income − expenses − labor */
  netTaxable: number;
};

export type TaxReport = {
  year: number;
  totalIncome: number;
  totalSalesTaxCollected: number;
  totalTaxDeductibleReceipts: number;
  totalLabor: number;
  netTaxableProfit: number;
  quarters: QuarterTaxRow[];
};

const roundMoney = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const isSettingsRow = (row: DocLike) =>
  !row ||
  row.jobName === '__settings__' ||
  row.documentType === 'settings' ||
  row.documenttype === 'settings' ||
  String(row.id || '').startsWith('SETTINGS-');

const isRecurringPlan = (row: DocLike) =>
  !!row &&
  (row.documentType === 'recurring_plan' ||
    row.documenttype === 'recurring_plan' ||
    String(row.id || '').startsWith('REC-'));

export function isTaxReportInvoice(row: DocLike): boolean {
  if (!row || isSettingsRow(row) || isRecurringPlan(row)) return false;
  const numU = String(row.invoiceNumber ?? row.invoicenumber ?? row.id ?? '').toUpperCase();
  const idU = String(row.id || '').toUpperCase();
  return (
    row.documentType === 'invoice' ||
    row.documenttype === 'invoice' ||
    numU.startsWith('INV') ||
    idU.startsWith('INV')
  );
}

export function isPaidTaxRow(row: DocLike): boolean {
  return String(row?.paymentStatus ?? row?.paymentstatus ?? '').toLowerCase() === 'paid';
}

/** Cash actually received on the invoice. */
export function cashReceivedForInvoice(doc: DocLike, invoiceTotal: number): number {
  const total = Math.max(0, num(invoiceTotal));
  const paidRaw = Math.max(0, num(doc?.amountPaid ?? doc?.amountpaid));
  if (paidRaw > 0.009) return total > 0 ? Math.min(paidRaw, total) : paidRaw;
  return isPaidTaxRow(doc) ? total : 0;
}

export function receiptExpenses(doc: DocLike): number {
  let list = doc?.receiptDetails ?? doc?.receiptdetails ?? [];
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return 0;
  return list.reduce((s: number, r: { amount?: unknown } | null) => s + num(r?.amount), 0);
}

/** Sales tax on the invoice, prorated by the paid share. */
export function salesTaxCollectedCash(doc: DocLike, invoiceTotal: number, received: number): number {
  const tax = Math.max(0, num(doc?.taxAmount ?? doc?.taxamount));
  if (!(tax > 0) || !(received > 0)) return 0;
  const total = Math.max(0, num(invoiceTotal));
  if (!(total > 0) || received >= total - 0.009) return tax;
  return tax * (received / total);
}

function docKey(doc: DocLike): string {
  return String(doc?.id ?? doc?.invoiceNumber ?? doc?.invoicenumber ?? '').toUpperCase();
}

/**
 * Build the tax report for a year from the active documents and archives.
 * `invoiceTotalOf` should be the same total function Reports uses (calculateGrandTotal).
 */
export function buildTaxReport(
  savedDocs: TaxReportDoc[] | null | undefined,
  archivedDocs: TaxReportDoc[] | null | undefined,
  year: number,
  invoiceTotalOf: (doc: TaxReportDoc) => number
): TaxReport {
  // Archive copy wins when the same invoice is in both lists.
  const byKey = new Map<string, TaxReportDoc>();
  let anon = 0;
  for (const d of [...(savedDocs || []), ...(archivedDocs || [])]) {
    if (!d) continue;
    const k = docKey(d) || `__anon_${anon++}`;
    byKey.set(k, d);
  }

  const quarters: QuarterTaxRow[] = [1, 2, 3, 4].map((q) => ({
    quarter: `Q${q}` as QuarterTaxRow['quarter'],
    income: 0,
    taxCollected: 0,
    expenses: 0,
    labor: 0,
    netTaxable: 0,
  }));

  for (const doc of byKey.values()) {
    if (!isTaxReportInvoice(doc)) continue;
    if (!doc.date) continue;
    const d = parseDateOnly(doc.date);
    if (!d || d.getFullYear() !== year) continue;

    const total = Math.max(0, num(invoiceTotalOf(doc)));
    const received = cashReceivedForInvoice(doc, total);
    // Nothing received and not marked paid: no cash-basis income yet.
    if (!(received > 0.009) && !isPaidTaxRow(doc)) continue;

    const q = quarters[Math.floor(d.getMonth() / 3)];
    q.income += received;
    q.taxCollected += salesTaxCollectedCash(doc, total, received);
    q.expenses += receiptExpenses(doc);
    q.labor += num(doc.laborAmount ?? doc.laboramount);
  }

  for (const q of quarters) {
    q.netTaxable = roundMoney(q.income - q.expenses - q.labor);
    q.income = roundMoney(q.income);
    q.taxCollected = roundMoney(q.taxCollected);
    q.expenses = roundMoney(q.expenses);
    q.labor = roundMoney(q.labor);
  }

  const sum = (f: (q: QuarterTaxRow) => number) => roundMoney(quarters.reduce((s, q) => s + f(q), 0));
  return {
    year,
    totalIncome: sum((q) => q.income),
    totalSalesTaxCollected: sum((q) => q.taxCollected),
    totalTaxDeductibleReceipts: sum((q) => q.expenses),
    totalLabor: sum((q) => q.labor),
    netTaxableProfit: sum((q) => q.netTaxable),
    quarters,
  };
}

/** CSV for "Export Full Tax Report". Quarter labels are Q1..Q4. */
export function buildTaxReportCsv(report: TaxReport): string {
  let csv = 'Quarter,Income Received,Sales Tax Collected,Deductible Expenses,Labor,Net Taxable Profit\n';
  for (const q of report.quarters) {
    csv += `${q.quarter},${q.income.toFixed(2)},${q.taxCollected.toFixed(2)},${q.expenses.toFixed(2)},${q.labor.toFixed(2)},${q.netTaxable.toFixed(2)}\n`;
  }
  csv += `\nTotal Income Received,${report.totalIncome.toFixed(2)}\n`;
  csv += `Total Sales Tax Collected,${report.totalSalesTaxCollected.toFixed(2)}\n`;
  csv += `Total Tax Deductible Receipts,${report.totalTaxDeductibleReceipts.toFixed(2)}\n`;
  csv += `Total Labor,${report.totalLabor.toFixed(2)}\n`;
  csv += `Net Taxable Profit,${report.netTaxableProfit.toFixed(2)}\n`;
  return csv;
}
