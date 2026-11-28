/**
 * Shared SMS opt-out helper. Every outbound text goes through sendSmsNotification, which uses
 * this module to (1) skip numbers already opted out and (2) record a number as opted out when
 * Twilio rejects a send with error 21610 ("Attempt to send to unsubscribed recipient").
 *
 * Storage and semantics are the existing sms_opt_ins table (lib/sms-opt-in-store.ts):
 * opted_in=false with a method that does not end in "_pending" means opted out. START / YES
 * from the recipient (app/api/sms/inbound) clears it again.
 */
import { getSmsOptIn, upsertSmsOptIn } from '@/lib/sms-opt-in-store';

/** Twilio: "Attempt to send to unsubscribed recipient" (the number replied STOP to our sender). */
export const TWILIO_UNSUBSCRIBED_ERROR_CODE = 21610;

/** `method` written to sms_opt_ins when the opt-out was learned from Twilio rather than a STOP text. */
export const TWILIO_21610_OPT_OUT_METHOD = 'twilio_21610';

export const OPTED_OUT_SEND_ERROR = 'Recipient opted out of SMS (STOP).';

/** Twilio codes arrive as numbers (REST JSON `code`, `error_code`) or strings (webhook `ErrorCode`). */
export function isTwilioUnsubscribedCode(code: unknown): boolean {
  if (code === null || code === undefined || code === '') return false;
  return Number(code) === TWILIO_UNSUBSCRIBED_ERROR_CODE;
}

/**
 * True only when sms_opt_ins says the number is opted out. A missing row, a pending START/YES,
 * or an unreadable table all return false (legacy numbers are not tracked yet, so fail open).
 */
export async function isSmsNumberOptedOut(e164: string): Promise<boolean> {
  try {
    const consent = await getSmsOptIn(e164);
    return !!consent?.optedOut;
  } catch (e) {
    console.warn('SMS opt-in check failed (continuing):', e);
    return false;
  }
}

/**
 * Call after any Twilio failure. If the failure is 21610, mark the number opted out in
 * sms_opt_ins so later sends skip it. Any other code leaves the number alone.
 * Returns true when the number was marked.
 */
export async function recordTwilioSendFailure(
  e164: string,
  errorCode: unknown,
  source = 'twilio_send_error'
): Promise<boolean> {
  if (!isTwilioUnsubscribedCode(errorCode)) return false;
  try {
    await upsertSmsOptIn({
      phone: e164,
      optedIn: false,
      method: TWILIO_21610_OPT_OUT_METHOD,
      source,
    });
    return true;
  } catch (e) {
    console.warn('SMS 21610 opt-out record failed:', e);
    return false;
  }
}

/** First word of an inbound text, upper-cased, punctuation stripped ("Stop." -> "STOP"). */
export function normalizeSmsKeyword(body: string): string {
  const first = String(body || '').trim().toUpperCase().split(/\s+/)[0] || '';
  return first.replace(/[^A-Z0-9]/g, '');
}

/** Twilio's standard opt-out keywords. */
const STOP_KEYWORDS = new Set(['STOP', 'STOPALL', 'CANCEL', 'UNSUBSCRIBE', 'END', 'QUIT']);

export function isStopKeyword(keyword: string): boolean {
  return STOP_KEYWORDS.has(keyword);
}
