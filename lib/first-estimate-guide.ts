/**
 * "Send your first estimate" guide for new accounts.
 *
 * State lives in the company SETTINGS profile JSON (`firstEstimateGuide`) plus a
 * per-workspace localStorage cache, so no database migration is needed.
 *
 * The guide shows only until the account's first sent estimate or invoice, or until
 * the owner hides it. It never shows to crew logins or to workspaces that already
 * have real activity (sent / approved / paid work, archived work, or documents
 * saved before send tracking existed).
 */

import { isSentOrNonDraftDocument, isWorkspaceDocumentId } from '@/lib/blank-estimate';

/**
 * When the guide started recording sends. Documents saved before this may already
 * have been sent with no record of it, so they count as "already sending".
 * Dec 5 2026, 8:07 AM ET (set at merge time).
 */
export const FIRST_ESTIMATE_GUIDE_TRACKING_SINCE = '2026-12-05T13:07:00.000Z';

export const FIRST_ESTIMATE_GUIDE_PROFILE_KEY = 'firstEstimateGuide';

export type FirstEstimateGuideState = {
  /** First successful estimate/invoice send seen by the app (ISO). */
  firstSentAt?: string | null;
  /** Owner hid the guide (ISO). */
  dismissedAt?: string | null;
};

export type GuideDocSummary = {
  /** Saved EST/INV documents (active + archived). */
  documentCount: number;
  /** Any sent / approved / paid / archived work. */
  hasSendActivity: boolean;
  /** Any document saved before send tracking existed (or with no created date). */
  hasLegacyDocuments: boolean;
};

export type FirstEstimateGuideInput = {
  isCrew: boolean;
  /** Both the guide state and the document list have finished loading. */
  loaded: boolean;
  state: FirstEstimateGuideState | null | undefined;
  docs: GuideDocSummary | null | undefined;
};

function validIso(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Reads the guide state from a SETTINGS profile (or a cached copy). Bad data reads as empty. */
export function readFirstEstimateGuideState(source: unknown): FirstEstimateGuideState {
  const rec =
    source && typeof source === 'object'
      ? ((source as Record<string, unknown>)[FIRST_ESTIMATE_GUIDE_PROFILE_KEY] ?? source)
      : null;
  if (!rec || typeof rec !== 'object') return {};
  const r = rec as Record<string, unknown>;
  const out: FirstEstimateGuideState = {};
  const sent = validIso(r.firstSentAt);
  const dismissed = validIso(r.dismissedAt);
  if (sent) out.firstSentAt = sent;
  if (dismissed) out.dismissedAt = dismissed;
  return out;
}

function earliest(a?: string | null, b?: string | null): string | null {
  const va = validIso(a);
  const vb = validIso(b);
  if (va && vb) return new Date(va).getTime() <= new Date(vb).getTime() ? va : vb;
  return va || vb || null;
}

/**
 * Merge two copies (server + local, or saved + pending). Once set, a timestamp is never
 * cleared, so a stale profile save can't bring the guide back.
 */
export function mergeFirstEstimateGuideState(
  ...states: Array<FirstEstimateGuideState | null | undefined>
): FirstEstimateGuideState {
  let firstSentAt: string | null = null;
  let dismissedAt: string | null = null;
  for (const s of states) {
    const st = readFirstEstimateGuideState(s || {});
    firstSentAt = earliest(firstSentAt, st.firstSentAt);
    dismissedAt = earliest(dismissedAt, st.dismissedAt);
  }
  const out: FirstEstimateGuideState = {};
  if (firstSentAt) out.firstSentAt = firstSentAt;
  if (dismissedAt) out.dismissedAt = dismissedAt;
  return out;
}

function createdAtMs(row: Record<string, unknown>): number | null {
  const raw = row.created_at ?? row.createdAt;
  if (!raw) return null;
  const ms = new Date(String(raw)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Summarise the workspace's saved documents for the guide. */
export function summarizeDocsForGuide(
  activeRows: unknown[] | null | undefined,
  archivedRows?: unknown[] | null,
  trackingSince: string = FIRST_ESTIMATE_GUIDE_TRACKING_SINCE
): GuideDocSummary {
  const sinceMs = new Date(trackingSince).getTime();
  let documentCount = 0;
  let hasSendActivity = false;
  let hasLegacyDocuments = false;
  const consider = (row: unknown, archived: boolean) => {
    if (!row || typeof row !== 'object') return;
    const rec = row as Record<string, unknown>;
    const id = String(rec.id ?? rec.invoiceNumber ?? rec.invoicenumber ?? '');
    if (!isWorkspaceDocumentId(id)) return;
    documentCount += 1;
    // Archived = paid / closed work: the account has clearly used the app.
    if (archived || isSentOrNonDraftDocument(rec)) hasSendActivity = true;
    const created = createdAtMs(rec);
    if (created === null || created < sinceMs) hasLegacyDocuments = true;
  };
  for (const r of activeRows || []) consider(r, false);
  for (const r of archivedRows || []) consider(r, true);
  return { documentCount, hasSendActivity, hasLegacyDocuments };
}

/** Why the guide is hidden (or 'show'). Exported for tests and logging. */
export function firstEstimateGuideDecision(
  input: FirstEstimateGuideInput
):
  | 'show'
  | 'crew'
  | 'loading'
  | 'dismissed'
  | 'already_sent'
  | 'has_activity'
  | 'legacy_documents' {
  if (input.isCrew) return 'crew';
  if (!input.loaded || !input.docs) return 'loading';
  const state = readFirstEstimateGuideState(input.state || {});
  if (state.dismissedAt) return 'dismissed';
  if (state.firstSentAt) return 'already_sent';
  if (input.docs.hasSendActivity) return 'has_activity';
  if (input.docs.hasLegacyDocuments) return 'legacy_documents';
  return 'show';
}

export function shouldShowFirstEstimateGuide(input: FirstEstimateGuideInput): boolean {
  return firstEstimateGuideDecision(input) === 'show';
}

export type GuideEditorInput = {
  clientName: string;
  emails: string[];
  phones: string[];
  items: Array<{ description?: unknown; total?: unknown; price?: unknown; qty?: unknown }>;
};

export type GuideStepId = 'client' | 'items' | 'send';

export type GuideProgress = {
  clientDone: boolean;
  itemsDone: boolean;
  /** First step that still needs doing. 'send' once client and line items are done. */
  current: GuideStepId;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hasDialablePhone(p: unknown): boolean {
  return String(p ?? '').replace(/\D/g, '').length >= 10;
}

function lineAmount(it: { total?: unknown; price?: unknown; qty?: unknown }): number {
  const total = Number(it.total);
  if (Number.isFinite(total) && total !== 0) return total;
  const price = Number(it.price) || 0;
  const qty = it.qty === undefined || it.qty === null || it.qty === '' ? 1 : Number(it.qty) || 0;
  return price * qty;
}

/** Step progress for the open estimate: client (name + email or phone), line items, send. */
export function guideProgress(input: GuideEditorInput): GuideProgress {
  const clientDone =
    String(input.clientName || '').trim().length > 0 &&
    ((input.emails || []).some((e) => EMAIL_RE.test(String(e || '').trim())) ||
      (input.phones || []).some(hasDialablePhone));
  const itemsDone = (input.items || []).some(
    (it) => String(it?.description ?? '').trim().length > 0 && lineAmount(it || {}) > 0
  );
  const current: GuideStepId = !clientDone ? 'client' : !itemsDone ? 'items' : 'send';
  return { clientDone, itemsDone, current };
}

/** True when a /api/documents/send response confirms at least one email or text went out. */
export function sendResponseDelivered(json: unknown): boolean {
  if (!json || typeof json !== 'object') return false;
  const j = json as Record<string, unknown>;
  const emails = Array.isArray(j.emailsSent) ? j.emailsSent.length : 0;
  const sms = Array.isArray(j.smsSent) ? j.smsSent.length : 0;
  return emails + sms > 0;
}

/**
 * Editable sample job. Prices are placeholders the owner replaces; descriptions say so.
 * qty 1 so the new "Total only" column default reads cleanly.
 */
export function sampleJobLineItems(now: number = Date.now()) {
  const lines = [
    { description: 'Prep and protect the work area (sample, edit or delete)', price: 150 },
    {
      description: 'Main job: describe the work here, e.g. "Replace 40 sq ft of bathroom floor tile" (sample)',
      price: 1200,
    },
    { description: 'Cleanup and haul-away (sample, edit or delete)', price: 100 },
  ];
  return lines.map((l, i) => ({
    id: now + i,
    description: l.description,
    qty: 1,
    unit: '',
    price: l.price,
    total: l.price,
  }));
}

export function firstEstimateGuideCacheKey(workspaceUserId: string): string {
  return `estimateace_first_estimate_guide_${workspaceUserId}`;
}
