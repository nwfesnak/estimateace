/**
 * Auto welcome email + SMS after a new account is created.
 * No CRM: uses the existing Resend + Twilio helpers in lib/notifications.ts.
 *
 * Hook points (server-side, once per account, claimed atomically in Postgres):
 *  - /api/billing/start-trial  (account that has a session right after signup)
 *  - /api/billing/status       (first login after the email-confirmation click; this is
 *                               the path real signups take because Supabase email
 *                               confirmation is ON, so there is no session at signup)
 */
import { sendEmailNotification, sendSmsNotification, formatPhoneE164 } from '@/lib/notifications';
import { COMPANY_POSTAL_BLOCK, companyPostalAddressHtml } from '@/lib/company-address';
import { cardFreeOffer } from '@/lib/billing';
import { claimSubscriptionMarker } from '@/lib/server-markers';
import { reserveSendQuota } from '@/lib/rate-limit';
import { getSmsOptIn } from '@/lib/sms-opt-in-store';
import {
  IN_APP_TUTORIALS_LINE,
  TUTORIAL_PLAYLIST_URL,
  WELCOME_VIDEOS,
} from '@/lib/onboarding-email-videos';

/**
 * Where the welcome email / text sends people. The public YouTube channel works on any
 * device with no login (a new user usually opens the email or text on a phone where the
 * app is not installed or signed in yet). The in-app Profile > Videos list needs a login.
 */
export const TUTORIAL_VIDEOS_URL = 'https://www.youtube.com/@EstimateAce';

/** Welcome email (non-promo) subject and inbox preview text. Nathan-approved 2026-12-12. */
export const WELCOME_SUBJECT = 'Welcome to EstimateAce: 3 videos to get you started';
export const WELCOME_PREVIEW =
  'A quick tour of the Dashboard, your first estimate, and setting up your business info.';

/** Sender + reply-to for the welcome email. */
export const WELCOME_FROM = 'EstimateAce <admin@estimateace.com>';
export const WELCOME_REPLY_TO = 'admin@estimateace.com';

/** Only welcome accounts whose email was confirmed this recently (never blast old users). */
export const WELCOME_MAX_CONFIRM_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export function getWelcomeVideoUrl(): string {
  return TUTORIAL_VIDEOS_URL;
}

export function getWelcomeAppUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'https://app.estimateace.com'
  )
    .trim()
    .replace(/\/$/, '');
}

/** In-app Contact Us (Profile → Billing / Contact Us). */
export function getWelcomeContactUrl(): string {
  return `${getWelcomeAppUrl()}/contact`;
}

/** True for the 6-month free offer (?promo=6mo and aliases). */
export function isSixMonthPromo(promo?: string | null): boolean {
  return cardFreeOffer(promo) === '6mo';
}

function firstName(name: string): string {
  const n = String(name || '').trim();
  return n ? n.split(/\s+/)[0] : 'there';
}

/**
 * Plain ASCII on purpose (one GSM-7 segment, 160 chars). Includes the STOP line.
 */
export function buildWelcomeSms(): string {
  return 'EstimateAce: Welcome! Start with 3 quick videos. Dashboard: https://youtu.be/TMFlCe29sh8 New estimate: https://youtu.be/hCRRkJeMANE Your profile: https://youtu.be/XQDxBknVDUU Reply STOP to opt out.';
}

/**
 * The starter-videos block shared by both welcome emails (Nathan-approved copy, 2026-12-12):
 * three short videos in watch order, the full 20-video playlist, and where to find the
 * tutorials in the app. Returns plain-text lines and an HTML fragment.
 */
export function buildStarterVideosBlock(): { text: string[]; html: string } {
  const text = [
    'To help you get going, here are 3 short videos to watch in this order:',
    '',
    ...WELCOME_VIDEOS.flatMap((v, i) => [`${i + 1}. ${v.label}`, `   ${v.url}`, '']),
    "Want to see them all? Here's the full playlist of 20 tutorials:",
    TUTORIAL_PLAYLIST_URL,
    '',
    IN_APP_TUTORIALS_LINE,
  ];
  const html = `
        <p style="margin:0 0 16px">To help you get going, here are 3 short videos to watch in this order:</p>
        <ol style="margin:0 0 16px;padding-left:22px">
          ${WELCOME_VIDEOS.map(
            (v) =>
              `<li style="margin:0 0 12px">${escapeHtml(v.label)}<br/><a href="${escapeAttr(v.url)}" style="color:#059669">${escapeHtml(v.url)}</a></li>`
          ).join('\n          ')}
        </ol>
        <p style="margin:0 0 16px">Want to see them all? Here's the full playlist of 20 tutorials:<br/>
          <a href="${escapeAttr(TUTORIAL_PLAYLIST_URL)}" style="color:#059669">${escapeHtml(TUTORIAL_PLAYLIST_URL)}</a>
        </p>
        <p style="margin:0 0 16px">${escapeHtml(IN_APP_TUTORIALS_LINE)}</p>
  `.trim();
  return { text, html };
}

export function buildSixMonthWelcomeEmail(input: {
  name?: string;
  company?: string;
}): { subject: string; text: string; html: string } {
  const who = firstName(input.name || '');
  const appUrl = getWelcomeAppUrl();
  const contactUrl = getWelcomeContactUrl();
  const company = String(input.company || '').trim().slice(0, 120);
  const companyLine = company ? ` for ${company}` : '';
  const subject = 'Welcome to EstimateAce: your 6 months are free';
  const text = [
    `Hi ${who},`,
    '',
    `Welcome to EstimateAce${companyLine}!`,
    '',
    'You get 6 months (180 days) of EstimateAce membership free, with no card required.',
    '',
    'The AI Receptionist and extra crew seats are billed separately if you choose to add them.',
    '',
    'After 6 months, it is $29.99/month or $249/year — and only if you choose to stay.',
    '',
    ...buildStarterVideosBlock().text,
    '',
    'Questions? Send them through Contact Us in the app (Profile → Billing / Contact Us):',
    contactUrl,
    '',
    'Log in to get started:',
    appUrl,
    '',
    buildHomeScreenSection(appUrl).text,
    '',
    'The EstimateAce team',
    '',
    'You are receiving this one-time welcome email because you created an EstimateAce account with the 6-month free offer.',
    '',
    COMPANY_POSTAL_BLOCK,
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#0f172a;max-width:560px;margin:0 auto">
      <div style="background:#059669;color:#fff;padding:18px 24px;border-radius:12px 12px 0 0">
        <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em">EstimateAce</div>
      </div>
      <div style="border:1px solid #e2e8f0;border-top:0;padding:24px;border-radius:0 0 12px 12px;background:#fff">
        <p style="margin:0 0 16px">Hi ${escapeHtml(who)},</p>
        <p style="margin:0 0 16px"><strong>Welcome to EstimateAce${escapeHtml(companyLine)}!</strong></p>
        <p style="margin:0 0 16px">You get <strong>6 months (180 days)</strong> of EstimateAce membership free, with <strong>no card required</strong>.</p>
        <p style="margin:0 0 16px">The AI Receptionist and extra crew seats are billed separately if you choose to add them.</p>
        <p style="margin:0 0 16px">After 6 months, it is <strong>$29.99/month</strong> or <strong>$249/year</strong> — and only if you choose to stay.</p>
        ${buildStarterVideosBlock().html}
        <p style="margin:0 0 16px">Questions? Send them through <strong>Contact Us</strong> in the app (Profile → Billing / Contact Us):</p>
        <p style="margin:20px 0">
          <a href="${escapeAttr(contactUrl)}"
             style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700">
            Open Contact Us
          </a>
        </p>
        <p style="font-size:14px;color:#475569;margin:0 0 16px">Or open this link:<br/>
          <a href="${escapeAttr(contactUrl)}" style="color:#059669">${escapeHtml(contactUrl)}</a>
        </p>
        <p style="margin:0 0 16px">Log in to get started:<br/>
          <a href="${escapeAttr(appUrl)}" style="color:#059669">${escapeHtml(appUrl)}</a>
        </p>
        ${buildHomeScreenSection(appUrl).html}
        <p style="margin:16px 0">The EstimateAce team</p>
        <p style="font-size:12px;color:#94a3b8;margin:0">You are receiving this one-time welcome email because you created an EstimateAce account with the 6-month free offer.</p>
        ${companyPostalAddressHtml()}
      </div>
    </div>
  `.trim();

  return { subject, text, html };
}

export function buildWelcomeEmail(input: {
  name?: string;
  company?: string;
  promo?: string | null;
}): { subject: string; text: string; html: string } {
  if (isSixMonthPromo(input.promo)) {
    return buildSixMonthWelcomeEmail(input);
  }
  const who = firstName(input.name || '');
  const appUrl = getWelcomeAppUrl();
  const company = String(input.company || '').trim().slice(0, 120);
  const companyLine = company ? ` for ${company}` : '';
  const subject = WELCOME_SUBJECT;
  const text = [
    `Hi ${who},`,
    '',
    `Welcome to EstimateAce${companyLine}!`,
    '',
    ...buildStarterVideosBlock().text,
    '',
    'Ready to start? Log in here:',
    appUrl,
    '',
    'Questions? Just reply to this email.',
    '',
    'The EstimateAce team',
    '',
    'You are receiving this one-time welcome email because you created an EstimateAce account.',
    '',
    COMPANY_POSTAL_BLOCK,
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#0f172a;max-width:560px">
      <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(WELCOME_PREVIEW)}</div>
      <p>Hi ${escapeHtml(who)},</p>
      <p><strong>Welcome to EstimateAce${escapeHtml(companyLine)}!</strong></p>
      ${buildStarterVideosBlock().html}
      <p>Ready to start? Log in here:<br/>
        <a href="${escapeAttr(appUrl)}" style="color:#059669">${escapeHtml(appUrl)}</a>
      </p>
      <p>Questions? Just reply to this email.</p>
      <p>The EstimateAce team</p>
      <p style="font-size:12px;color:#94a3b8">You are receiving this one-time welcome email because you created an EstimateAce account.</p>
      ${companyPostalAddressHtml()}
    </div>
  `.trim();

  return { subject, text, html };
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}

/**
 * Short, email-safe steps for saving the web app to the phone home screen.
 * Covers iOS 18 Share-button and iOS 26+ ••• then Share, plus current and
 * still-rolling-out Chrome for Android menu labels.
 */
export function buildHomeScreenSection(appUrl = getWelcomeAppUrl()): { text: string; html: string } {
  const url = String(appUrl || 'https://app.estimateace.com').trim().replace(/\/$/, '') || 'https://app.estimateace.com';
  const text = [
    'Put EstimateAce on your home screen',
    '',
    `iPhone (Safari): Open ${url} in Safari. Tap Share (the square with an up arrow), or on newer iPhones tap the ••• menu next to the address bar, then Share. Scroll down or tap View More, then tap Add to Home Screen, then Add.`,
    '',
    `Android (Chrome): Open ${url} in Chrome. Tap the 3-dot menu, then tap Add to Home screen, Install app, or Install and create shortcut. Tap Add or Install.`,
  ].join('\n');

  const html = `
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="margin:20px 0;border-collapse:collapse;border:1px solid #e2e8f0;background:#f8fafc">
      <tr>
        <td style="padding:16px 18px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#0f172a">
          <p style="margin:0 0 10px;font-weight:700;color:#0f172a">Put EstimateAce on your home screen</p>
          <p style="margin:0 0 10px;font-size:14px;color:#334155"><strong>iPhone (Safari):</strong> Open <a href="${escapeAttr(url)}" style="color:#059669">${escapeHtml(url)}</a> in Safari. Tap Share (the square with an up arrow), or on newer iPhones tap the ••• menu next to the address bar, then Share. Scroll down or tap View More, then tap Add to Home Screen, then Add.</p>
          <p style="margin:0;font-size:14px;color:#334155"><strong>Android (Chrome):</strong> Open <a href="${escapeAttr(url)}" style="color:#059669">${escapeHtml(url)}</a> in Chrome. Tap the 3-dot menu, then tap Add to Home screen, Install app, or Install and create shortcut. Tap Add or Install.</p>
        </td>
      </tr>
    </table>
  `.trim();

  return { text, html };
}

export type WelcomeChannelResult = { ok: boolean; error?: string; skipped?: string };

export type WelcomeSendResult = {
  attempted: boolean;
  skippedReason?: string;
  email?: WelcomeChannelResult;
  sms?: WelcomeChannelResult;
};

/**
 * Send the welcome email (if an address is given) and SMS (only if a phone number is
 * given AND the number has not opted out with STOP). Never throws: each channel's
 * failure is returned, logged, and never blocks signup.
 */
export async function sendWelcomeOnboarding(input: {
  email?: string | null;
  phone?: string | null;
  name?: string | null;
  company?: string | null;
  /** When '6mo' (or an alias), send the 6-month-free welcome instead of the tutorial one. */
  promo?: string | null;
  /** Stable per-account key; Resend drops a second email with the same key within 24h. */
  idempotencyKey?: string;
  /** Signed up on the 6-month promo link (no welcome text even if the promo trial wasn't granted). */
  promoSignup?: boolean;
}): Promise<WelcomeSendResult> {
  const email = String(input.email || '').trim();
  const phone = String(input.phone || '').trim();
  const name = String(input.name || '').trim();
  const company = String(input.company || '').trim();

  if (!email && !phone) {
    return { attempted: false, skippedReason: 'No email or phone on signup.' };
  }

  const result: WelcomeSendResult = { attempted: true };

  if (email && email.includes('@')) {
    try {
      const msg = buildWelcomeEmail({ name, company, promo: input.promo });
      result.email = await sendEmailNotification(email, msg.subject, msg.text, {
        html: msg.html,
        from: WELCOME_FROM,
        replyTo: WELCOME_REPLY_TO,
        idempotencyKey: input.idempotencyKey,
      });
    } catch (e) {
      result.email = { ok: false, error: e instanceof Error ? e.message : 'email error' };
    }
    if (!result.email.ok) console.warn('welcome email failed:', result.email.error);
  }

  // 6-month promo signups get the welcome EMAIL only: the phone number on that form is
  // unverified, and texting it let promo spam trigger texts to strangers (Nathan approved
  // 2026-12-01). Other signups still get the welcome text.
  if (phone && (input.promoSignup || isSixMonthPromo(input.promo))) {
    result.sms = { ok: false, skipped: 'promo_signup' };
  } else if (phone) {
    try {
      const e164 = formatPhoneE164(phone);
      if (!e164) {
        result.sms = { ok: false, skipped: 'invalid_phone' };
      } else {
        // Respect STOP: skip when the number is recorded as opted out. A missing row
        // (never texted before) is allowed, same rule as every other transactional text.
        let optedOut = false;
        try {
          optedOut = Boolean((await getSmsOptIn(e164))?.optedOut);
        } catch (e) {
          console.warn('welcome sms opt-out check failed (continuing):', e);
        }
        if (optedOut) {
          result.sms = { ok: false, skipped: 'opted_out' };
        } else {
          result.sms = await sendSmsNotification(e164, buildWelcomeSms());
        }
      }
    } catch (e) {
      result.sms = { ok: false, error: e instanceof Error ? e.message : 'sms error' };
    }
    if (result.sms && !result.sms.ok && !result.sms.skipped) {
      console.warn('welcome sms failed:', result.sms.error);
    }
  }

  return result;
}

type UserLike = {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

/**
 * Pure check used by /api/billing/status: should this signed-in user be considered for
 * the welcome? Crew logins never are, the email must be confirmed, and the confirmation
 * must be recent (so deploying this never welcomes long-standing accounts).
 */
export function welcomeSkipReason(user: UserLike | null | undefined, now = Date.now()): string | null {
  if (!user?.id) return 'no user';
  if (user.app_metadata?.is_crew === true) return 'crew login';
  const confirmedAt = user.email_confirmed_at || user.confirmed_at;
  if (!confirmedAt) return 'email not confirmed';
  const ms = new Date(confirmedAt).getTime();
  if (!Number.isFinite(ms) || now - ms > WELCOME_MAX_CONFIRM_AGE_MS) return 'not a new signup';
  return null;
}

/**
 * Send the welcome once per account. The "sent" marker is server-only
 * (subscriptions.welcome_onboarding_sent_at, writable only by the service role) and is
 * claimed atomically BEFORE sending, so retries, replays, parallel calls and re-renders
 * can never send twice. Delivery is at-most-once: if a provider fails the failure is
 * logged and the welcome is not retried. Each channel also counts against the
 * workspace's daily send caps.
 */
export async function maybeSendAndPersistWelcomeOnboarding(input: {
  admin: unknown;
  userId: string;
  email?: string | null;
  phone?: string | null;
  name?: string | null;
  company?: string | null;
  promo?: string | null;
  promoSignup?: boolean;
}): Promise<WelcomeSendResult> {
  const claim = await claimSubscriptionMarker(input.admin, input.userId, 'welcome_onboarding_sent_at');
  if (claim === 'already') {
    return { attempted: false, skippedReason: 'Welcome already sent.' };
  }
  if (claim === 'unavailable') {
    return { attempted: false, skippedReason: 'Welcome marker unavailable; not sending.' };
  }

  let email = String(input.email || '').trim();
  let phone = String(input.phone || '').trim();
  if (email && (await reserveSendQuota(input.userId, 'email', 1))) email = '';
  // No welcome text for 6-month promo signups (see sendWelcomeOnboarding).
  const promoSignup = Boolean(input.promoSignup) || isSixMonthPromo(input.promo);
  if (phone && !promoSignup && (await reserveSendQuota(input.userId, 'sms', 1))) phone = '';

  return sendWelcomeOnboarding({
    email,
    phone,
    name: input.name,
    company: input.company,
    promo: input.promo,
    promoSignup,
    idempotencyKey: `welcome:${input.userId}`,
  });
}
