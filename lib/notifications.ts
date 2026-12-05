export function formatPhoneE164(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 11) return `+${digits}`;
  return null;
}

export type NotificationResult = {
  emailsSent: string[];
  smsSent: string[];
  errors: string[];
};

const DEFAULT_FROM_DOMAIN = 'estimateace.com';
const DEFAULT_PLATFORM_FROM = 'EstimateAce <notifications@estimateace.com>';

/** Domain used for outbound From addresses (must be verified in Resend). */
export function getNotificationFromDomain(): string {
  const fromEnv = (process.env.NOTIFICATION_FROM_DOMAIN || '').trim().toLowerCase();
  if (fromEnv) return fromEnv.replace(/^@/, '');

  const full = (process.env.NOTIFICATION_FROM_EMAIL || '').trim();
  const angle = full.match(/<([^>]+)>/);
  const addr = (angle?.[1] || full).trim();
  const at = addr.lastIndexOf('@');
  if (at > 0) {
    const domain = addr.slice(at + 1).toLowerCase();
    if (domain && !domain.includes('resend.dev')) return domain;
  }
  return DEFAULT_FROM_DOMAIN;
}

/**
 * Build a client-facing From header from the contractor company name.
 * Example: "Mitigation Hero" → Mitigation Hero <mitigationhero@estimateace.com>
 * Local-part is a slug of the company; domain must stay on the verified Resend domain.
 */
export function buildCompanyFromAddress(companyName?: string | null): string {
  const raw = String(companyName || '').trim();
  if (!raw) return DEFAULT_PLATFORM_FROM;

  // Strip characters unsafe in email display names
  const safeDisplay = raw.replace(/[<>\r\n"]/g, '').slice(0, 80) || 'EstimateAce';

  // "Mitigation Hero" → mitigationhero
  let local = safeDisplay
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 40);

  if (!local) local = 'notifications';

  const domain = getNotificationFromDomain();
  // Quote display name so Resend accepts names with spaces / punctuation
  const quoted = `"${safeDisplay.replace(/\\/g, '\\\\')}"`;
  return `${quoted} <${local}@${domain}>`;
}

export async function sendEmailNotification(
  to: string,
  subject: string,
  text: string,
  options?: {
    html?: string;
    replyTo?: string;
    /** When set, From becomes "Company Name <slug@yourdomain.com>" */
    companyName?: string;
    /** Override full From header (advanced) */
    from?: string;
    /** Resend attachments (content is base64). Keep the total well under 40 MB. */
    attachments?: Array<{ filename: string; content: string; contentType?: string }>;
    /** Resend Idempotency-Key: the same key within 24h never sends a second email. */
    idempotencyKey?: string;
    /** Extra email headers (for example List-Unsubscribe). */
    headers?: Record<string, string>;
  }
): Promise<{ ok: boolean; error?: string; id?: string }> {
  const resendKey = process.env.RESEND_API_KEY;

  const fromEmail =
    (options?.from || '').trim() ||
    (options?.companyName
      ? buildCompanyFromAddress(options.companyName)
      : (process.env.NOTIFICATION_FROM_EMAIL || '').trim() || DEFAULT_PLATFORM_FROM);

  if (!resendKey) {
    return { ok: false, error: 'Email service not configured. Add RESEND_API_KEY to Vercel (and redeploy).' };
  }

  const trimmedTo = String(to || '').trim();
  if (!trimmedTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedTo)) {
    return { ok: false, error: `Invalid email address: ${to}` };
  }

  // Guard: test domain cannot email clients
  if (/onboarding@resend\.dev/i.test(fromEmail)) {
    return {
      ok: false,
      error:
        'From address is still Resend test mode (onboarding@resend.dev). In Vercel set NOTIFICATION_FROM_EMAIL to EstimateAce <notifications@estimateace.com>, verify estimateace.com in Resend, then redeploy.',
    };
  }

  const platformFrom =
    (process.env.NOTIFICATION_FROM_EMAIL || '').trim() || DEFAULT_PLATFORM_FROM;

  const attemptSend = async (from: string) => {
    const payload: Record<string, unknown> = {
      from,
      to: [trimmedTo],
      subject,
      text,
    };
    if (options?.html) payload.html = options.html;
    if (options?.headers && Object.keys(options.headers).length) payload.headers = options.headers;
    if (options?.attachments?.length) {
      payload.attachments = options.attachments.map((a) => ({
        filename: a.filename,
        content: a.content,
        ...(a.contentType ? { content_type: a.contentType } : {}),
      }));
    }
    if (options?.replyTo) {
      const rt = String(options.replyTo).trim();
      if (rt && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rt) && !/@estimateace\.com$/i.test(rt)) {
        // Reply-To can be contractor Gmail/etc.; skip if invalid
        payload.reply_to = rt;
      } else if (rt && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rt)) {
        payload.reply_to = rt;
      }
    }

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
        // Same key for the From-address retries below: Resend rejects a reused key with a
        // different body, so suffix it with the From actually used.
        ...(options?.idempotencyKey
          ? { 'Idempotency-Key': `${options.idempotencyKey}:${from}`.slice(0, 256) }
          : {}),
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await response.text();
    let parsed: any = {};
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      /* ignore */
    }

    if (response.ok) return { ok: true as const, id: parsed?.id as string | undefined, from };
    const resendMsg = String(parsed?.message || bodyText || 'unknown error');
    return {
      ok: false as const,
      error: `Email failed (${response.status}) from ${from}: ${resendMsg}`,
      resendMsg,
      status: response.status,
    };
  };

  try {
    // Normalize platform From if env is still test mode
    let safePlatform = platformFrom;
    if (/onboarding@resend\.dev/i.test(safePlatform)) {
      safePlatform = DEFAULT_PLATFORM_FROM;
    }

    const first = await attemptSend(fromEmail);
    if (first.ok) return { ok: true, id: first.id };

    // Always retry with platform From when company-slug / custom From fails
    // (Resend often rejects unverified local-parts like companyname@domain)
    if (fromEmail !== safePlatform && !/onboarding@resend\.dev/i.test(fromEmail)) {
      console.warn('[email] retry with platform From after:', first.error);
      const second = await attemptSend(safePlatform);
      if (second.ok) return { ok: true, id: second.id };
      // Last resort: plain address without display name
      const plain = DEFAULT_PLATFORM_FROM;
      if (safePlatform !== plain) {
        const third = await attemptSend(plain);
        if (third.ok) return { ok: true, id: third.id };
        return {
          ok: false,
          error: `${first.error} · retry: ${second.error} · final: ${third.error}`,
        };
      }
      return {
        ok: false,
        error: `${first.error} · retry: ${second.error}`,
      };
    }

    // First attempt was already platform From — try plain default once
    if (fromEmail !== DEFAULT_PLATFORM_FROM) {
      const last = await attemptSend(DEFAULT_PLATFORM_FROM);
      if (last.ok) return { ok: true, id: last.id };
      return { ok: false, error: `${first.error} · final: ${last.error}` };
    }

    return { ok: false, error: first.error };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unknown email error' };
  }
}

export async function sendSmsNotification(
  phone: string,
  body: string,
  options?: { waitForStatus?: boolean; skipOptInCheck?: boolean }
): Promise<{
  ok: boolean;
  error?: string;
  sid?: string;
  status?: string;
  to?: string;
  /** Twilio error code when Twilio rejected or failed the send. */
  errorCode?: number;
  /** True when the number is opted out (skipped before Twilio, or Twilio answered 21610). */
  optedOut?: boolean;
}> {
  const twilioSid = process.env.TWILIO_ACCOUNT_SID;
  const twilioToken = process.env.TWILIO_AUTH_TOKEN;
  const twilioFrom = process.env.TWILIO_PHONE_NUMBER;
  /** Prefer Messaging Service for A2P 10DLC (one number serves all EstimateAce users). */
  const messagingServiceSid = (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim();

  if (!twilioSid || !twilioToken || (!twilioFrom && !messagingServiceSid)) {
    return {
      ok: false,
      error:
        'SMS service not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER (and ideally TWILIO_MESSAGING_SERVICE_SID for A2P).',
    };
  }

  const to = formatPhoneE164(phone);
  if (!to) {
    return { ok: false, error: `Invalid phone number: ${phone}` };
  }

  // US numbers only (blocks international / Caribbean SMS-pumping destinations).
  const { isUsPhoneE164, rateLimit, SEND_LIMITS } = await import('@/lib/rate-limit');
  if (!isUsPhoneE164(to)) {
    return { ok: false, error: 'Text messages can only be sent to US phone numbers.', to };
  }

  // Platform-wide daily safety valve on our Twilio bill.
  const globalCap = await rateLimit('send:sms:global', 24 * 60 * 60, SEND_LIMITS.smsGlobalPerDay());
  if (!globalCap.allowed) {
    console.error('SMS global daily cap reached; refusing send');
    return { ok: false, error: 'Text messaging is temporarily paused. Please try again later.', to };
  }

  // Respect STOP: skip opted-out numbers before calling Twilio. skipOptInCheck is only for sends the
  // recipient just asked for (login code, double-opt-in prompt); Twilio still enforces STOP there and
  // a 21610 answer is recorded below. Missing row (null) = legacy / not tracked yet, so allow.
  const smsOptOut = await import('@/lib/sms-opt-out');
  if (!options?.skipOptInCheck) {
    if (await smsOptOut.isSmsNumberOptedOut(to)) {
      return { ok: false, error: smsOptOut.OPTED_OUT_SEND_ERROR, to, optedOut: true };
    }
  }

  try {
    const twilioAuth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
    const params = new URLSearchParams({
      To: to,
      Body: body.slice(0, 1600),
    });
    // A2P: send via Messaging Service when configured (number must be in that service's sender pool)
    if (messagingServiceSid) {
      params.set('MessagingServiceSid', messagingServiceSid);
    } else if (twilioFrom) {
      params.set('From', twilioFrom);
    }

    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${twilioAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }
    );

    const raw = await response.text();
    let parsed: any = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* ignore */
    }

    if (!response.ok) {
      const code = parsed?.code ? ` (${parsed.code})` : '';
      const msg = String(parsed?.message || raw || 'unknown error');
      const errorCode = Number(parsed?.code) || undefined;
      // 21610: the recipient texted STOP to our sender. Remember it so we stop trying.
      const optedOut = await smsOptOut.recordTwilioSendFailure(to, parsed?.code, 'twilio_send_error');
      return {
        ok: false,
        error: `SMS failed${code}: ${msg}`,
        to,
        ...(errorCode ? { errorCode } : {}),
        ...(optedOut ? { optedOut: true } : {}),
      };
    }

    const sid = String(parsed?.sid || '');
    let status = String(parsed?.status || 'queued');

    // Optional short poll — Twilio accepts messages that later undeliver (e.g. 30032)
    if (options?.waitForStatus && sid) {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 1200));
        try {
          const stRes = await fetch(
            `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages/${sid}.json`,
            { headers: { Authorization: `Basic ${twilioAuth}` } }
          );
          if (stRes.ok) {
            const st = await stRes.json();
            status = String(st.status || status);
            const errCode = st.error_code;
            if (status === 'delivered') break;
            if (status === 'failed' || status === 'undelivered') {
              // A Messaging Service can accept the message and fail it later with 21610.
              const optedOut = await smsOptOut.recordTwilioSendFailure(to, errCode, 'twilio_status_poll');
              const hint =
                optedOut
                  ? ' The recipient replied STOP to our number, so they are now marked opted out (Twilio error 21610).'
                  : errCode === 30034
                  ? ' Sending number is not in an approved A2P 10DLC campaign (Twilio Console → Messaging → Regulatory Compliance / Messaging Service sender pool).'
                  : errCode === 30007
                    ? ' Carrier filtered the message as spam (Twilio error 30007).'
                    : errCode === 30003 || errCode === 30005 || errCode === 30006
                      ? ` The phone number cannot receive texts (Twilio error ${errCode}).`
                      : errCode === 30032
                  ? ' Toll-free number is not verified for US SMS (Twilio Console → Toll-Free Verification).'
                  : errCode === 21608
                    ? ' Trial accounts can only text verified numbers (Twilio Console → Verified Caller IDs).'
                    : errCode
                      ? ` Twilio error ${errCode}.`
                      : '';
              return {
                ok: false,
                error: `SMS ${status}.${hint}`,
                sid,
                status,
                to,
                ...(Number(errCode) ? { errorCode: Number(errCode) } : {}),
                ...(optedOut ? { optedOut: true } : {}),
              };
            }
          }
        } catch {
          break;
        }
      }
    }

    return { ok: true, sid, status, to };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unknown SMS error' };
  }
}