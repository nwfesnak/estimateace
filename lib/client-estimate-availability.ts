/**
 * Client approval link for an estimate that no longer exists (deleted) or was converted to an
 * invoice. Conversion saves the job under INV-<rest> and deletes the EST-<rest> row, so the old
 * estimate link finds nothing and used to fall back to a $0.00 shell with an active Approve button.
 *
 * Read-only helpers: they only SELECT from estimates / archive-est.
 */

export const ESTIMATE_UNAVAILABLE_MESSAGE =
  'This estimate is no longer available. Reply to the estimate email to reach your contractor.';

export type EstimateAvailability = {
  unavailable: boolean;
  /** 'deleted' = no row anywhere; 'converted' = the job is now an invoice. */
  reason?: 'deleted' | 'converted';
  convertedInvoiceNumber?: string;
};

type DocRow = Record<string, unknown>;
/** Minimal read-only view of the Supabase admin client used here. */
/** Supabase admin client (or a test stub). Only read queries are issued. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ReadClient = { from: (table: string) => any };

function docTypeOf(row: DocRow | null | undefined): string {
  return String(row?.documentType ?? row?.documenttype ?? row?.document_type ?? '')
    .trim()
    .toLowerCase();
}

function numberOf(row: DocRow | null | undefined): string {
  return String(row?.invoiceNumber ?? row?.invoicenumber ?? row?.id ?? '').trim();
}

/** EST-XXXX -> INV-XXXX (same rule as "Convert to Invoice"). Null when the id is not an EST- id. */
export function convertedInvoiceIdFor(estId: string): string | null {
  const id = String(estId || '').trim();
  const m = id.match(/^EST([-_]?)(.+)$/i);
  if (!m) return null;
  return `INV${m[1]}${m[2]}`;
}

async function findInTable(admin: ReadClient, table: string, uid: string, key: string): Promise<DocRow | null> {
  try {
    const byId = await admin.from(table).select('*').eq('id', key).eq('user_id', uid).maybeSingle();
    if (byId?.data) return byId.data;
  } catch {
    /* table may not exist */
  }
  for (const col of ['invoiceNumber', 'invoicenumber']) {
    try {
      const byNum = await admin
        .from(table)
        .select('*')
        .eq('user_id', uid)
        .eq(col, key)
        .limit(1)
        .maybeSingle();
      if (byNum?.data) return byNum.data;
    } catch {
      /* column/table may not exist */
    }
  }
  return null;
}

/**
 * Decide whether an estimate client link points at a deleted or converted estimate.
 * `row` is the estimates row the route already loaded for {uid, inv} (null when none).
 */
export async function resolveEstimateAvailability(
  admin: ReadClient,
  input: { uid: string; inv: string; typ: string; row: DocRow | null }
): Promise<EstimateAvailability> {
  const { uid, inv, typ, row } = input;
  if (typ !== 'estimate') return { unavailable: false };

  if (row) {
    if (docTypeOf(row) === 'invoice') {
      return { unavailable: true, reason: 'converted', convertedInvoiceNumber: numberOf(row) || undefined };
    }
    return { unavailable: false };
  }

  // Nothing in estimates. Look for the converted invoice (active, then archived).
  const invId = convertedInvoiceIdFor(inv);
  if (invId) {
    const active = await findInTable(admin, 'estimates', uid, invId);
    if (active && docTypeOf(active) !== 'estimate') {
      return { unavailable: true, reason: 'converted', convertedInvoiceNumber: numberOf(active) || invId };
    }
    const archivedInv = await findInTable(admin, 'archive-est', uid, invId);
    if (archivedInv && docTypeOf(archivedInv) !== 'estimate') {
      return { unavailable: true, reason: 'converted', convertedInvoiceNumber: numberOf(archivedInv) || invId };
    }
  }

  // Archived estimate (archive moves the row out of estimates).
  const archivedEst = await findInTable(admin, 'archive-est', uid, inv);
  if (archivedEst && docTypeOf(archivedEst) === 'invoice') {
    return { unavailable: true, reason: 'converted', convertedInvoiceNumber: numberOf(archivedEst) || undefined };
  }

  return { unavailable: true, reason: 'deleted' };
}
