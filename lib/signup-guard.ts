/**
 * Signup anti-abuse rules (pure; no Supabase / Next imports so tests and every route
 * share them). Nathan approved 2026-12-01 5:03 PM ET:
 *  1. Disposable / temporary email domains can't sign up (and never get a free trial).
 *  2. At most SIGNUP_IP_LIMIT signups per IP address per hour (IP stored only as a hash).
 *  3. An email or phone number that already had a free trial (even on an account that
 *     was deleted since) can still sign up, but gets no new free trial.
 *
 * Identity keys are normalized before hashing so trivial variations map to the same key:
 *  - email: lowercased; "+tag" removed from the local part; for gmail.com /
 *    googlemail.com the dots are removed too (Gmail ignores them).
 *  - phone: E.164 (same rule as formatPhoneE164 in lib/notifications.ts: 10 digits → +1).
 * Only sha256 hashes are stored (public.trial_identity_history), never the raw value.
 * supabase/signup-abuse-guards-2026-12.sql mirrors these rules in SQL for the backfill;
 * scripts/test-signup-guard.test.mjs checks the two stay identical.
 */
import { createHash } from 'node:crypto';
import { DISPOSABLE_EMAIL_DOMAINS_RAW } from '@/lib/disposable-email-domains';

export const DISPOSABLE_EMAIL_MESSAGE =
  "Temporary or disposable email addresses can't be used to sign up. Please use your regular business or personal email.";

export const SIGNUP_IP_RATE_LIMIT_MESSAGE =
  'Too many accounts were created from this network in the last hour. Please try again later or contact support.';

export const PRIOR_TRIAL_MESSAGE =
  'This email or phone number has already used an EstimateAce free trial, so a new free trial is not available. Your account is ready: subscribe any time to keep using EstimateAce.';

export type TrialBlockedCopy = { title: string; message: string };

/**
 * What the paywall says to someone who signed up for a free trial that this email / phone
 * is not eligible for (so they never land on a plain "Subscribe" screen with no explanation).
 * `matched` says which identity already had a trial; the other person's account is never named.
 */
export function trialBlockedCopy(
  reason: TrialBlockReason | string | null | undefined,
  matched: Array<'email' | 'phone'> | null | undefined,
  offerLabel = 'free'
): TrialBlockedCopy {
  if (reason === 'disposable_email') {
    return {
      title: 'Free trial not available',
      message: `Your ${offerLabel} trial can't be started with a temporary or disposable email address. Your account is ready: subscribe to start your plan, or contact support to use a different email.`,
    };
  }
  const m = new Set(matched || []);
  const what = m.has('email') && m.has('phone') ? 'email and phone number have' : m.has('email') ? 'email has' : m.has('phone') ? 'phone number has' : 'email or phone number has';
  return {
    title: 'Free trial not available',
    message: `Your ${offerLabel} trial wasn't started because this ${what} already been used for an EstimateAce free trial. No card was needed to sign up, and nothing was charged. If this is a mistake (for example you are testing with your own number), email support and we'll review it. Otherwise you can subscribe below to start your plan.`,
  };
}

/** Signups per IP per hour. Override with SIGNUP_IP_LIMIT_PER_HOUR. */
export const SIGNUP_IP_LIMIT = { max: 5, windowSec: 60 * 60 } as const;

export function signupIpLimitPerHour(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(String(env.SIGNUP_IP_LIMIT_PER_HOUR || ''), 10);
  return Number.isFinite(n) && n > 0 ? n : SIGNUP_IP_LIMIT.max;
}

let disposableSet: Set<string> | null = null;
function disposableDomains(): Set<string> {
  if (!disposableSet) {
    disposableSet = new Set(
      DISPOSABLE_EMAIL_DOMAINS_RAW.split('\n')
        .map((d) => d.trim())
        .filter(Boolean)
    );
  }
  return disposableSet;
}

/** Lowercased domain of an email address, or '' when it isn't a single-@ address. */
export function emailDomain(email: string | null | undefined): string {
  const e = String(email || '').trim().toLowerCase();
  const parts = e.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return '';
  return parts[1].replace(/\.+$/, '');
}

/**
 * True when the email's domain (or any parent domain, e.g. x.mailinator.com) is on the
 * vendored disposable-domain list.
 */
export function isDisposableEmail(email: string | null | undefined): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  const set = disposableDomains();
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (set.has(labels.slice(i).join('.'))) return true;
  }
  return false;
}

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/** Canonical email for trial history (see header). null when not a usable address. */
export function normalizeEmailIdentity(email: string | null | undefined): string | null {
  const e = String(email || '').trim().toLowerCase();
  const parts = e.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let [local, domain] = parts;
  local = local.split('+')[0];
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  if (!local) return null;
  return `${local}@${domain}`;
}

/** E.164 phone for trial history, or null (same digits rule as formatPhoneE164). */
export function normalizePhoneIdentity(phone: string | null | undefined): string | null {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 11) return `+${digits}`;
  return null;
}

export type TrialIdentityKind = 'email' | 'phone';
export type TrialIdentity = { kind: TrialIdentityKind; hash: string };

/** sha256 hex of "ea-trial:v1:<kind>:<normalized value>". */
export function trialIdentityHash(kind: TrialIdentityKind, normalized: string): string {
  return createHash('sha256').update(`ea-trial:v1:${kind}:${normalized}`, 'utf8').digest('hex');
}

/** Hashes for every usable identity among the given email / phone numbers (deduped). */
export function trialIdentities(input: {
  email?: string | null;
  phones?: Array<string | null | undefined>;
}): TrialIdentity[] {
  const out = new Map<string, TrialIdentity>();
  const email = normalizeEmailIdentity(input.email);
  if (email) {
    const hash = trialIdentityHash('email', email);
    out.set(hash, { kind: 'email', hash });
  }
  for (const p of input.phones || []) {
    const phone = normalizePhoneIdentity(p);
    if (phone) {
      const hash = trialIdentityHash('phone', phone);
      out.set(hash, { kind: 'phone', hash });
    }
  }
  return [...out.values()];
}

/** Short, non-reversible IP key for rate-limit buckets (the raw IP is never stored). */
export function hashIp(ip: string | null | undefined): string {
  const v = String(ip || '').trim().toLowerCase() || 'unknown';
  return createHash('sha256').update(`ea-signup-ip:v1:${v}`, 'utf8').digest('hex').slice(0, 32);
}

export type TrialBlockReason = 'disposable_email' | 'prior_trial';
