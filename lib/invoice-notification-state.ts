/**
 * Per-invoice notification controls: pause / resume the automatic client reminders for
 * one invoice, and remember the last client notification (time + channel).
 *
 * Where it lives: the company SETTINGS-<ownerId> row's profile JSON, under the key
 * `invoiceNotificationState`, as a map of invoice id -> { paused, pausedAt, lastAt, ... }.
 * No database migration is needed.
 *
 * Why not the invoice's own profile: the editor rebuilds a document's profile from the
 * company snapshot on every save (saveToDB, Mark paid, conversions), so server-written
 * keys on the document (such as the reminder cron's `_invoiceLastReminderAt`) can be
 * dropped by a later save. Company-profile saves merge the stored SETTINGS profile first
 * (`upsertUserSettingsProfile`), and crew logins cannot write SETTINGS rows, so state kept
 * there is not overwritten by document saves. Server writers use compare-and-set on
 * `updated_at` with a re-read retry so two writers do not clobber each other.
 */

import { readInvoiceSentAt } from '@/lib/invoice-sent';
import { readInvoiceLastReminderAt } from '@/lib/invoice-reminders';

export const INVOICE_NOTIFICATION_STATE_KEY = 'invoiceNotificationState';

export type InvoiceNotificationChannel = 'email' | 'sms';
export type InvoiceNotificationKind = 'manual' | 'reminder';

export type InvoiceNotificationEntry = {
  paused?: boolean;
  pausedAt?: string | null;
  resumedAt?: string | null;
  /** Latest client notification recorded by the server (manual Send or reminder cron). */
  lastAt?: string | null;
  lastChannels?: InvoiceNotificationChannel[];
  lastKind?: InvoiceNotificationKind;
};

export type InvoiceNotificationStateMap = Record<string, InvoiceNotificationEntry>;

export type LastInvoiceNotification = {
  at: string;
  /** Empty when the channel was not recorded (sends before this feature). */
  channels: InvoiceNotificationChannel[];
  kind: InvoiceNotificationKind | 'unknown';
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function profileObjectOf(row: unknown): Record<string, unknown> {
  const raw = (row as { profile?: unknown } | null | undefined)?.profile;
  if (isPlainObject(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      /* ignore */
    }
  }
  return {};
}

function normalizeChannels(v: unknown): InvoiceNotificationChannel[] {
  const list = Array.isArray(v) ? v : [];
  const out: InvoiceNotificationChannel[] = [];
  for (const c of list) {
    if ((c === 'email' || c === 'sms') && !out.includes(c)) out.push(c);
  }
  return out;
}

function validIso(v: unknown): string | null {
  const s = String(v || '').trim();
  if (!s) return null;
  return Number.isFinite(Date.parse(s)) ? s : null;
}

/** Read the per-invoice map from a SETTINGS profile (missing / malformed -> {}). */
export function readInvoiceNotificationState(settingsProfile: unknown): InvoiceNotificationStateMap {
  const profile = isPlainObject(settingsProfile) ? settingsProfile : {};
  const raw = profile[INVOICE_NOTIFICATION_STATE_KEY];
  if (!isPlainObject(raw)) return {};
  const out: InvoiceNotificationStateMap = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!id || !isPlainObject(entry)) continue;
    const e: InvoiceNotificationEntry = {};
    if (entry.paused === true) e.paused = true;
    else if (entry.paused === false) e.paused = false;
    if (typeof entry.pausedAt === 'string') e.pausedAt = entry.pausedAt;
    if (typeof entry.resumedAt === 'string') e.resumedAt = entry.resumedAt;
    const lastAt = validIso(entry.lastAt);
    if (lastAt) e.lastAt = lastAt;
    const channels = normalizeChannels(entry.lastChannels);
    if (channels.length) e.lastChannels = channels;
    if (entry.lastKind === 'manual' || entry.lastKind === 'reminder') e.lastKind = entry.lastKind;
    out[id] = e;
  }
  return out;
}

export function isInvoiceNotificationsPaused(
  state: InvoiceNotificationStateMap | null | undefined,
  invoiceId: unknown
): boolean {
  const id = String(invoiceId || '').trim();
  if (!id || !state) return false;
  return state[id]?.paused === true;
}

/** Return a new SETTINGS profile with this invoice paused / resumed (other keys untouched). */
export function withInvoiceNotificationsPaused(
  settingsProfile: unknown,
  invoiceId: string,
  paused: boolean,
  nowIso: string
): Record<string, unknown> {
  const profile = isPlainObject(settingsProfile) ? { ...settingsProfile } : {};
  const state = readInvoiceNotificationState(profile);
  const prev = state[invoiceId] || {};
  const next: InvoiceNotificationEntry = {
    ...prev,
    paused,
    ...(paused ? { pausedAt: nowIso } : { resumedAt: nowIso }),
  };
  profile[INVOICE_NOTIFICATION_STATE_KEY] = { ...state, [invoiceId]: next };
  return profile;
}

/**
 * Return a new SETTINGS profile recording a client notification for this invoice.
 * Keeps the latest time only; an older event never replaces a newer one.
 */
export function withInvoiceNotificationSent(
  settingsProfile: unknown,
  invoiceId: string,
  event: { at: string; channels: InvoiceNotificationChannel[]; kind: InvoiceNotificationKind }
): Record<string, unknown> {
  const profile = isPlainObject(settingsProfile) ? { ...settingsProfile } : {};
  const at = validIso(event.at);
  if (!invoiceId || !at) return profile;
  const state = readInvoiceNotificationState(profile);
  const prev = state[invoiceId] || {};
  const prevMs = prev.lastAt ? Date.parse(prev.lastAt) : NaN;
  if (Number.isFinite(prevMs) && prevMs > Date.parse(at)) return profile;
  const channels = normalizeChannels(event.channels);
  const next: InvoiceNotificationEntry = {
    ...prev,
    lastAt: at,
    lastKind: event.kind,
    lastChannels: channels,
  };
  profile[INVOICE_NOTIFICATION_STATE_KEY] = { ...state, [invoiceId]: next };
  return profile;
}

/**
 * Latest client notification for an invoice, from every source we have:
 *  - server log in SETTINGS (`invoiceNotificationState[id].lastAt`, with channel, going forward)
 *  - invoice profile `_invoiceSentAt` (manual Send; written by the editor, no channel)
 *  - invoice profile `_invoiceLastReminderAt` (reminder cron; no channel)
 * So invoices sent before this feature still show a time when those older marks exist.
 */
export function deriveLastInvoiceNotification(
  invoiceRow: unknown,
  entry: InvoiceNotificationEntry | null | undefined
): LastInvoiceNotification | null {
  const candidates: LastInvoiceNotification[] = [];
  const sentAt = validIso(readInvoiceSentAt(invoiceRow));
  if (sentAt) candidates.push({ at: sentAt, channels: [], kind: 'manual' });
  const reminderAt = validIso(readInvoiceLastReminderAt(invoiceRow));
  if (reminderAt) candidates.push({ at: reminderAt, channels: [], kind: 'reminder' });
  const loggedAt = validIso(entry?.lastAt);
  if (loggedAt) {
    candidates.push({
      at: loggedAt,
      channels: normalizeChannels(entry?.lastChannels),
      kind: entry?.lastKind || 'unknown',
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const best = candidates[0];
  // Same moment recorded twice (e.g. manual Send stamps _invoiceSentAt and the server log):
  // prefer the record that knows the channel.
  if (best.channels.length === 0) {
    const sameMoment = candidates.find(
      (c) => c.channels.length > 0 && Math.abs(Date.parse(c.at) - Date.parse(best.at)) < 5 * 60 * 1000
    );
    if (sameMoment) return { ...best, channels: sameMoment.channels, kind: sameMoment.kind };
  }
  return best;
}

export function invoiceNotificationChannelLabel(channels: InvoiceNotificationChannel[]): string {
  const hasEmail = channels.includes('email');
  const hasSms = channels.includes('sms');
  if (hasEmail && hasSms) return 'Email + SMS';
  if (hasEmail) return 'Email';
  if (hasSms) return 'SMS';
  return '';
}

/** "Last notification: Dec 7, 2026, 3:12 PM · Email" in the viewer's (contractor's) local time. */
export function formatLastInvoiceNotification(
  last: LastInvoiceNotification | null,
  opts: { timeZone?: string; locale?: string } = {}
): string {
  if (!last) return 'Last notification: None sent yet';
  const d = new Date(last.at);
  if (Number.isNaN(d.getTime())) return 'Last notification: None sent yet';
  let when: string;
  try {
    when = d.toLocaleString(opts.locale || 'en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    });
  } catch {
    when = d.toLocaleString();
  }
  const channel = invoiceNotificationChannelLabel(last.channels);
  return `Last notification: ${when}${channel ? ` · ${channel}` : ''}`;
}
