/**
 * Pure helpers for the "Active | Archived" toggle on the Estimates and Invoices lists.
 * Archived rows come from the existing archive-est table (no schema change).
 * Handles both camelCase and lowercase column names, like the rest of the app.
 */

export type ArchiveListKind = 'estimates' | 'invoices';
export type ArchiveListTab = 'active' | 'archived';

const str = (v: unknown) => String(v ?? '');

export function isArchiveSettingsRow(row: any): boolean {
  return (
    !row ||
    row.jobName === '__settings__' ||
    row.documentType === 'settings' ||
    row.documenttype === 'settings' ||
    str(row.id).startsWith('SETTINGS-')
  );
}

export function isArchiveRecurringPlanRow(row: any): boolean {
  if (!row) return false;
  return (
    row.documentType === 'recurring_plan' ||
    row.documenttype === 'recurring_plan' ||
    str(row.id).startsWith('REC-')
  );
}

/** Legacy canceled recurring filed as INV-REC-* (same rule as isArchivedCanceledRecurring). */
export function isArchiveCanceledRecurringRow(row: any): boolean {
  if (!row) return false;
  const id = str(row.id);
  const inv = str(row.invoiceNumber ?? row.invoicenumber);
  if (/^INV-REC-/i.test(id) || /^INV-REC-/i.test(inv)) return true;
  const rec = row.profile?._recurring;
  return !!(rec && (rec.originalPlanId || rec.purpose === 'client_recurring'));
}

export function isArchiveInvoiceRow(row: any): boolean {
  if (isArchiveSettingsRow(row) || isArchiveRecurringPlanRow(row)) return false;
  const num = str(row.invoiceNumber ?? row.invoicenumber ?? row.id).toUpperCase();
  const id = str(row.id).toUpperCase();
  return (
    row.documentType === 'invoice' ||
    row.documenttype === 'invoice' ||
    num.startsWith('INV') ||
    id.startsWith('INV')
  );
}

/** Which list's Archived tab a row belongs to; null = neither (settings, recurring plans). */
export function archiveRowKind(row: any): ArchiveListKind | null {
  if (isArchiveSettingsRow(row) || isArchiveRecurringPlanRow(row) || isArchiveCanceledRecurringRow(row)) {
    return null;
  }
  return isArchiveInvoiceRow(row) ? 'invoices' : 'estimates';
}

function archivedTime(row: any): number {
  const t = Date.parse(str(row?.archived_at ?? row?.updated_at));
  return Number.isFinite(t) ? t : 0;
}

/** Archived rows of one kind, newest archived first. Does not mutate the input. */
export function filterArchivedForList(rows: any[] | null | undefined, kind: ArchiveListKind): any[] {
  return (rows || [])
    .filter((r) => archiveRowKind(r) === kind)
    .slice()
    .sort((a, b) => archivedTime(b) - archivedTime(a));
}

/**
 * Build the estimates-table payload that restores an archive-est row.
 * Same mapping as retrieveArchive in app/page.tsx (no archived_at on estimates).
 */
export function buildUnarchivePayload(
  archRow: any,
  uid: string,
  now: string = new Date().toISOString()
): Record<string, any> {
  const id = String(archRow.id);
  const g = (camel: string, lower?: string) => {
    const l = lower || camel.toLowerCase();
    if (archRow[camel] !== undefined && archRow[camel] !== null) return archRow[camel];
    if (archRow[l] !== undefined && archRow[l] !== null) return archRow[l];
    return null;
  };
  const toArray = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const toNum = (v: any): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const toBool = (v: any, defaultVal = false): boolean => {
    if (v === true || v === 1 || v === 'true') return true;
    if (v === false || v === 0 || v === 'false') return false;
    return defaultVal;
  };
  const itemsRaw = g('items') ?? [];
  const receiptDetailsRaw = g('receiptDetails', 'receiptdetails') ?? [];
  return {
    id,
    user_id: archRow.user_id || archRow.userId || uid,
    documentType: g('documentType', 'documenttype') || 'estimate',
    jobName: g('jobName', 'jobname'),
    address: g('address'),
    city: g('city'),
    state: g('state'),
    zipCode: g('zipCode', 'zipcode'),
    phones: toArray(g('phones')),
    emails: toArray(g('emails')),
    date: g('date'),
    invoiceNumber: g('invoiceNumber', 'invoicenumber') || id,
    items: Array.isArray(itemsRaw) ? itemsRaw : [],
    terms: g('terms'),
    laborHours: toNum(g('laborHours', 'laborhours')),
    laborRate: toNum(g('laborRate', 'laborrate')),
    laborFixedAmount: toNum(g('laborFixedAmount', 'laborfixedamount')),
    useHourlyLabor: toBool(g('useHourlyLabor', 'usehourlylabor'), true),
    laborAmount: toNum(g('laborAmount', 'laboramount')),
    taxRate: toNum(g('taxRate', 'taxrate')),
    taxAmount: toNum(g('taxAmount', 'taxamount')),
    isTaxExempt: toBool(g('isTaxExempt', 'istaxexempt'), false),
    taxLabor: toBool(g('taxLabor', 'taxlabor'), true),
    photoUrls: toArray(g('photoUrls', 'photourls')),
    videoUrls: toArray(g('videoUrls', 'videourls')),
    receiptUrls: toArray(g('receiptUrls', 'receipturls')),
    receiptDetails: Array.isArray(receiptDetailsRaw) ? receiptDetailsRaw : [],
    dueDate: g('dueDate', 'duedate'),
    paymentStatus: g('paymentStatus', 'paymentstatus') || 'pending',
    amountPaid: toNum(g('amountPaid', 'amountpaid')),
    paymentMethod: g('paymentMethod', 'paymentmethod'),
    profile: archRow.profile && typeof archRow.profile === 'object' ? archRow.profile : {},
    updated_at: now,
  };
}
