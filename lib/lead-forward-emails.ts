/**
 * Extra lead notification emails (Profile → Email summaries / lead forwarding).
 *
 * Stored as `leadForwardExtraEmails: string[]` in the owner's SETTINGS-<owner> profile JSON,
 * the same place as the existing lead settings (monitoredEmail, aiReceptionist.notifyEmail).
 * No schema change.
 *
 * Used when a new AI Receptionist lead (call or SMS) emails the owner: the primary
 * "Notify email" still gets its own send exactly as before, and each extra address
 * gets a separate copy afterwards, so one bad extra address can't block the primary.
 */

export const LEAD_FORWARD_EXTRA_EMAILS_KEY = 'leadForwardExtraEmails';
export const MAX_EXTRA_LEAD_FORWARD_EMAILS = 5;
export const MAX_LEAD_FORWARD_EMAIL_LENGTH = 254;

/** Same shape check the email sender (lib/notifications.ts) uses. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeLeadEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidLeadEmail(raw: unknown): boolean {
  const v = String(raw ?? '').trim();
  return v.length > 0 && v.length <= MAX_LEAD_FORWARD_EMAIL_LENGTH && EMAIL_RE.test(v);
}

/** Split a typed value on commas, semicolons or whitespace (paste-friendly). */
export function splitLeadEmailInput(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export type ExtraLeadEmailsResult = {
  emails: string[];
  /** Entries that were not a valid email address. */
  invalid: string[];
  /** Entries dropped because they repeat another entry or the primary address. */
  duplicates: string[];
  /** Entries dropped because the list is already at the cap. */
  overLimit: string[];
};

/**
 * Clean a list of extra addresses: trim + lowercase, drop invalid ones, de-duplicate
 * (including against the primary address), keep order, cap at MAX_EXTRA_LEAD_FORWARD_EMAILS.
 * Never throws; anything that isn't an array or string gives an empty list.
 */
export function cleanExtraLeadForwardEmails(
  raw: unknown,
  primary?: unknown,
  max: number = MAX_EXTRA_LEAD_FORWARD_EMAILS
): ExtraLeadEmailsResult {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? splitLeadEmailInput(raw)
      : [];
  const primaryKey = normalizeLeadEmail(primary);
  const seen = new Set<string>();
  const out: ExtraLeadEmailsResult = { emails: [], invalid: [], duplicates: [], overLimit: [] };
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const parts = splitLeadEmailInput(item);
    for (const part of parts) {
      if (!isValidLeadEmail(part)) {
        out.invalid.push(part);
        continue;
      }
      const key = normalizeLeadEmail(part);
      if ((primaryKey && key === primaryKey) || seen.has(key)) {
        out.duplicates.push(part);
        continue;
      }
      if (out.emails.length >= max) {
        out.overLimit.push(part);
        continue;
      }
      seen.add(key);
      out.emails.push(key);
    }
  }
  return out;
}

/** Read the stored extra list from a SETTINGS profile (missing key → []). */
export function extraLeadForwardEmailsFromProfile(profile: unknown, primary?: unknown): string[] {
  const p = profile && typeof profile === 'object' ? (profile as Record<string, unknown>) : {};
  return cleanExtraLeadForwardEmails(p[LEAD_FORWARD_EXTRA_EMAILS_KEY], primary).emails;
}

/**
 * Extra recipients for a lead email, given the primary address that is (or would be)
 * used today. Empty when nothing is configured, so callers keep today's behavior.
 */
export function buildExtraLeadRecipients(profile: unknown, primary: unknown): string[] {
  return extraLeadForwardEmailsFromProfile(profile, primary);
}

type SendResult = { ok: boolean; error?: string } | unknown;
export type LeadEmailSender = (
  to: string,
  subject: string,
  text: string,
  options?: { companyName?: string }
) => Promise<SendResult>;

/**
 * Send the primary lead email exactly as today (same single call, same arguments), then
 * send a separate copy to each extra address. Extra sends are isolated: a rejected or
 * thrown extra never affects the primary result. Returns the primary result.
 */
export async function sendLeadEmailWithExtras(input: {
  send: LeadEmailSender;
  primary: string;
  extras: string[];
  subject: string;
  text: string;
  options?: { companyName?: string };
  onExtraError?: (to: string, error: unknown) => void;
}): Promise<{ primarySent: boolean; primaryResult?: SendResult; extrasSent: string[]; extrasFailed: string[] }> {
  const extrasSent: string[] = [];
  const extrasFailed: string[] = [];
  let primarySent = false;
  let primaryResult: SendResult | undefined;
  let primaryError: unknown;
  let primaryThrew = false;

  if (input.primary && input.primary.includes('@')) {
    try {
      primaryResult = await input.send(input.primary, input.subject, input.text, input.options);
      primarySent = true;
    } catch (e) {
      primaryThrew = true;
      primaryError = e;
    }
  }

  for (const to of input.extras) {
    try {
      const r = (await input.send(to, input.subject, input.text, input.options)) as { ok?: boolean } | undefined;
      if (r && typeof r === 'object' && r.ok === false) extrasFailed.push(to);
      else extrasSent.push(to);
    } catch (e) {
      extrasFailed.push(to);
      try {
        input.onExtraError?.(to, e);
      } catch {
        /* ignore */
      }
    }
  }

  // Keep today's error behavior for the primary send (caller's try/catch sees it).
  if (primaryThrew) throw primaryError;
  return { primarySent, primaryResult, extrasSent, extrasFailed };
}
