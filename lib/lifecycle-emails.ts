/**
 * Lifecycle emails for brand-new accounts: a day-1 "send your first estimate" nudge, a
 * day-3 tip, and two video follow-ups (day 5 "getting paid", day 7 "next steps"). Pure logic only (who is eligible, and what the emails say); all I/O lives in
 * lib/lifecycle-emails-runner.ts + lib/lifecycle-emails-deps.ts.
 *
 * Safety rules baked in here:
 *  - OFF by default. Nothing is sent unless LIFECYCLE_EMAILS_MODE is exactly "send".
 *  - No backfill. Only accounts created at/after LIFECYCLE_EMAILS_START_AT are ever
 *    eligible. If that variable is missing or invalid, nobody is eligible.
 *  - Skipped once the account has sent a document, or has opted out.
 *  - Never deletes or changes user data.
 */
import { lifecycleUnsubscribeUrl } from '@/lib/lifecycle-unsubscribe-token';
import { COMPANY_POSTAL_BLOCK, companyPostalAddressHtml } from '@/lib/company-address';
import {
  GETTING_PAID_VIDEOS,
  NEXT_STEPS_VIDEOS,
  TUTORIAL_PLAYLIST_URL,
  type OnboardingVideoLink,
} from '@/lib/onboarding-email-videos';

export type LifecycleKind =
  | 'day1_first_estimate'
  | 'day3_tip'
  | 'day5_getting_paid'
  | 'day7_next_steps';
/** Send order. The age windows below follow the same order and never overlap. */
/** Kinds sent even to accounts that already sent an estimate/invoice (Nathan, 2026-12-12: Email 2). */
export const LIFECYCLE_KINDS_IGNORE_DOCUMENT_SENT: readonly LifecycleKind[] = ['day5_getting_paid'];

export const LIFECYCLE_KINDS: readonly LifecycleKind[] = [
  'day1_first_estimate',
  'day3_tip',
  'day5_getting_paid',
  'day7_next_steps',
];

export const LIFECYCLE_POLICY = {
  from: 'EstimateAce <admin@estimateace.com>',
  replyTo: 'admin@estimateace.com',
  /**
   * Age windows (hours since the account was created). The windows do not overlap and have a
   * grace period, so one missed daily run still sends, but a late account is never sent a
   * stale email (a day-1 nudge on day 4) and never gets two emails in one run.
   */
  windows: {
    day1_first_estimate: { fromHours: 24, toHours: 72 },
    day3_tip: { fromHours: 72, toHours: 120 },
    // Onboarding series follow-ups (video emails). Placed after the existing tip so nobody gets
    // two emails close together: day 5 (120h-168h) and day 7 (168h-240h).
    day5_getting_paid: { fromHours: 120, toHours: 168 },
    day7_next_steps: { fromHours: 168, toHours: 240 },
  } as Record<LifecycleKind, { fromHours: number; toHours: number }>,
  /** Hard cap per daily run, a seatbelt against a bad start date. */
  maxPerRun: 100,
  /**
   * A send that Resend rejected is retried on later daily runs (while the account is still
   * inside the email's age window), up to this many attempts in total, then given up on.
   */
  maxAttempts: 3,
} as const;

/**
 * The only address the test-send path can ever email. Hardcoded on purpose: it is not read
 * from env or from the request, so no input can widen it.
 */
export const LIFECYCLE_TEST_RECIPIENT = 'nwfesnak@gmail.com';

const HOUR = 60 * 60 * 1000;

export type LifecycleMode = 'send' | 'dry-run';

/** Only the exact value "send" turns sending on. Anything else (unset, "true", "on") is dry-run. */
export function lifecycleModeFromEnv(raw: string | undefined | null): LifecycleMode {
  return String(raw || '').trim().toLowerCase() === 'send' ? 'send' : 'dry-run';
}

/** ISO start date from env; null when missing or unparseable (fail closed: nobody eligible). */
export function lifecycleStartAtFromEnv(raw: string | undefined | null): Date | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d : null;
}

export type LifecycleCandidate = {
  user_id: string;
  email: string | null;
  full_name?: string | null;
  company?: string | null;
  created_at: string;
  /** subscriptions.first_document_sent_at: set the first time the account sends an estimate/invoice. */
  first_document_sent_at?: string | null;
  /** subscriptions.lifecycle_opted_out_at: set when the person used the unsubscribe link. */
  lifecycle_opted_out_at?: string | null;
};

export type LifecycleLogRow = {
  user_id: string;
  kind: string;
  /** 'sending' (claimed, outcome unknown: never retried), 'sent', or 'failed' (Resend rejected it). */
  status?: string | null;
  /** How many sends have been attempted so far (1 after the first). */
  attempts?: number | null;
};

export type LifecyclePlanItem = {
  candidate: LifecycleCandidate;
  kind: LifecycleKind;
  /** 0 for a first send; N when this is a retry after N failed attempts. */
  priorAttempts: number;
};

/** A failed row with attempts left is retried; anything else in the log is final. */
export function isRetryableLogRow(r: LifecycleLogRow): boolean {
  if (r.status !== 'failed') return false;
  const attempts = Number(r.attempts ?? 1);
  return Number.isFinite(attempts) && attempts >= 1 && attempts < LIFECYCLE_POLICY.maxAttempts;
}

function ms(v: string | null | undefined): number {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Which email (if any) is due for this account right now, ignoring the send log. */
export function dueLifecycleKind(
  c: LifecycleCandidate,
  now: Date,
  startAt: Date | null
): LifecycleKind | null {
  if (!startAt) return null; // no backfill: without a start date nobody qualifies
  if (!c.user_id) return null;
  const created = ms(c.created_at);
  if (!Number.isFinite(created)) return null;
  if (created < startAt.getTime()) return null; // existing accounts are never emailed
  if (!c.email || !EMAIL_RE.test(String(c.email).trim())) return null;
  if (c.lifecycle_opted_out_at) return null; // respect opt-out
  const ageH = (now.getTime() - created) / HOUR;
  for (const kind of LIFECYCLE_KINDS) {
    const w = LIFECYCLE_POLICY.windows[kind];
    if (ageH >= w.fromHours && ageH < w.toHours) {
      // Already sent an estimate: nothing to nudge, except Email 2 (goes to everyone in its window).
      if (c.first_document_sent_at && !LIFECYCLE_KINDS_IGNORE_DOCUMENT_SENT.includes(kind)) return null;
      return kind;
    }
  }
  return null;
}

/** Everyone who should get an email in this run: due, not opted out, not yet sent that kind. */
export function selectLifecycleSends(
  candidates: LifecycleCandidate[],
  log: LifecycleLogRow[],
  now: Date,
  startAt: Date | null
): LifecyclePlanItem[] {
  // Rows that are final (sent, in flight, or out of attempts) block a repeat; a failed row
  // with attempts left does not, and carries its attempt count into the plan.
  const done = new Set<string>();
  const retry = new Map<string, number>();
  for (const r of log) {
    const key = `${r.user_id}:${r.kind}`;
    if (isRetryableLogRow(r)) retry.set(key, Number(r.attempts ?? 1));
    else done.add(key);
  }
  const seen = new Set<string>();
  const out: LifecyclePlanItem[] = [];
  for (const c of candidates) {
    if (seen.has(c.user_id)) continue;
    seen.add(c.user_id);
    const kind = dueLifecycleKind(c, now, startAt);
    if (!kind) continue;
    const key = `${c.user_id}:${kind}`;
    if (done.has(key)) continue;
    out.push({ candidate: c, kind, priorAttempts: retry.get(key) ?? 0 });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Email copy. Rules: say "invoices" (never "PDF"); no promo counts; no promises about what
// happens after the trial; short and friendly, from EstimateAce.
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function firstName(name: string | null | undefined): string {
  const n = String(name || '').trim();
  return n ? n.split(/\s+/)[0].slice(0, 40) : 'there';
}

export function lifecycleAppUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'https://app.estimateace.com'
  )
    .trim()
    .replace(/\/$/, '');
}

type Copy = {
  subject: string;
  /** Inbox preview text (hidden preheader in the HTML). */
  preview?: string;
  intro: string[];
  stepsTitle?: string;
  steps?: string[];
  /** Video links: each is a label with its URL on the next line. */
  videos?: readonly OnboardingVideoLink[];
  outro: string[];
  /** Call-to-action button. Omitted for the plain video emails. */
  button?: string;
};

const IN_APP_AND_PLAYLIST_LINE =
  'All the tutorials are on the Video Tutorials page in the app (Profile, then Video Tutorials), and in the full playlist:';

const COPY: Record<LifecycleKind, Copy> = {
  day1_first_estimate: {
    subject: 'Send your first estimate in 5 minutes',
    intro: [
      'Thanks for signing up for EstimateAce. The quickest way to see how it works is to send one real estimate. It takes about 5 minutes.',
    ],
    stepsTitle: 'Here is all it takes:',
    steps: [
      'Open EstimateAce and tap to start a new estimate.',
      "Add your client's name and their phone number or email.",
      'Add a line or two: a short description and a total.',
      'Tap Send. Your client gets a link to review and approve it.',
    ],
    outro: [
      'You do not need to fill in every field. A short description and a total is enough, and you can add quantities and extra detail later.',
      'Two AI buttons under each line description can help. Tap "🤖 Grok AI" to help write and explain the line description, or tap "💰 AI Price Quote (Online Data)" to help price the line.',
      'Want a full breakdown of every feature? Open Profile, tap "🎥 Video Tutorials", and watch the videos in the app.',
      'Stuck on anything? Just reply to this email and we will help.',
    ],
    button: 'Start your first estimate',
  },
  day3_tip: {
    subject: 'A quick tip: keep estimates simple, then send invoices the same way',
    intro: [
      'A quick tip from the EstimateAce team, in case you have not sent your first estimate yet.',
    ],
    stepsTitle: 'Three things that make it faster:',
    steps: [
      'Keep it simple. A short description and a total is a complete line. Use the Columns button in the estimate editor if you want to add quantity, unit price or more detail.',
      'Send it from your phone, right at the job site, while the work is fresh in your client\u2019s mind.',
      'When the job is done, turn the estimate into an invoice and send it the same way.',
    ],
    outro: [
      'Two AI buttons under each line description can help. Tap "🤖 Grok AI" to help write and explain the line description, or tap "💰 AI Price Quote (Online Data)" to help price the line.',
      'Want a full breakdown of every feature? Open Profile, tap "🎥 Video Tutorials", and watch the videos in the app.',
      'Questions? Just reply to this email.',
    ],
    button: 'Open EstimateAce',
  },
  day5_getting_paid: {
    subject: 'Getting paid: your estimates list and client payments',
    preview: 'Two short videos on finding your estimates and setting up ways for clients to pay you.',
    intro: [
      'Once your estimates start going out, these short videos show you how to keep track of them and get paid.',
    ],
    videos: GETTING_PAID_VIDEOS,
    outro: [`${IN_APP_AND_PLAYLIST_LINE}\n${TUTORIAL_PLAYLIST_URL}`, 'Questions? Just reply to this email.'],
  },
  day7_next_steps: {
    subject: 'Next steps: scheduling, recurring charges, and crew',
    preview: 'Short videos on booking jobs on the Calendar, billing repeat clients, and adding crew.',
    intro: [
      "When you're ready for more, these short videos cover scheduling jobs, billing repeat clients, and bringing your crew into EstimateAce.",
    ],
    videos: NEXT_STEPS_VIDEOS,
    outro: [`${IN_APP_AND_PLAYLIST_LINE}\n${TUTORIAL_PLAYLIST_URL}`, 'Questions? Just reply to this email.'],
  },
};

/** HTML for a paragraph: escaped, URLs turned into links, newlines into line breaks. */
function paragraphHtml(p: string): string {
  return escapeHtml(p)
    .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#059669">${u}</a>`)
    .replace(/\n/g, '<br/>');
}

export function buildLifecycleEmail(
  kind: LifecycleKind,
  input: { name?: string | null; userId: string; appUrl?: string; test?: boolean }
): { subject: string; text: string; html: string; unsubscribeUrl: string } {
  const copy = COPY[kind];
  const appUrl = (input.appUrl || lifecycleAppUrl()).replace(/\/$/, '');
  const who = firstName(input.name);
  const unsubscribeUrl = lifecycleUnsubscribeUrl(appUrl, input.userId);
  const footer =
    'You are receiving this because you created an EstimateAce account. Not interested in these tips?';

  const testNotice = input.test
    ? 'TEST SEND: this copy went only to the EstimateAce owner for review. The unsubscribe link below belongs to a sample account.'
    : '';

  const text = [
    ...(testNotice ? [testNotice, ''] : []),
    `Hi ${who},`,
    '',
    ...copy.intro.flatMap((p) => [p, '']),
    ...(copy.stepsTitle ? [copy.stepsTitle] : []),
    ...(copy.steps || []).map((s, i) => `${i + 1}. ${s}`),
    ...(copy.steps ? [''] : []),
    ...(copy.videos || []).flatMap((v) => [v.label, v.url, '']),
    ...copy.outro.flatMap((p) => [p, '']),
    ...(copy.button ? [`${copy.button}: ${appUrl}`, ''] : []),
    'The EstimateAce team',
    '',
    `${footer} Unsubscribe: ${unsubscribeUrl}`,
    '',
    COMPANY_POSTAL_BLOCK,
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#0f172a;max-width:560px;margin:0 auto">
      ${copy.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(copy.preview)}</div>` : ''}
      <div style="background:#059669;color:#fff;padding:18px 24px;border-radius:12px 12px 0 0">
        <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em">EstimateAce</div>
      </div>
      <div style="border:1px solid #e2e8f0;border-top:0;padding:24px;border-radius:0 0 12px 12px;background:#fff">
        ${testNotice ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fef3c7;color:#92400e;border-radius:8px;font-size:13px">${escapeHtml(testNotice)}</p>` : ''}
        <p style="margin:0 0 16px">Hi ${escapeHtml(who)},</p>
        ${copy.intro.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join('\n        ')}
        ${copy.stepsTitle ? `<p style="margin:0 0 8px;font-weight:700">${escapeHtml(copy.stepsTitle)}</p>` : ''}
        ${copy.steps ? `<ol style="margin:0 0 16px;padding-left:22px">
          ${copy.steps.map((x) => `<li style="margin:0 0 6px">${escapeHtml(x)}</li>`).join('\n          ')}
        </ol>` : ''}
        ${(copy.videos || [])
          .map(
            (v) =>
              `<p style="margin:0 0 16px">${escapeHtml(v.label)}<br/><a href="${escapeHtml(v.url)}" style="color:#059669">${escapeHtml(v.url)}</a></p>`
          )
          .join('\n        ')}
        ${copy.outro.map((p) => `<p style="margin:0 0 16px">${paragraphHtml(p)}</p>`).join('\n        ')}
        ${copy.button ? `<p style="margin:20px 0">
          <a href="${escapeHtml(appUrl)}"
             style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700">
            ${escapeHtml(copy.button)}
          </a>
        </p>` : ''}
        <p style="margin:16px 0">The EstimateAce team</p>
        <p style="font-size:12px;color:#94a3b8;margin:0">${escapeHtml(footer)}
          <a href="${escapeHtml(unsubscribeUrl)}" style="color:#64748b">Unsubscribe</a></p>
        ${companyPostalAddressHtml()}
      </div>
    </div>
  `.trim();

  return { subject: input.test ? `[TEST] ${copy.subject}` : copy.subject, text, html, unsubscribeUrl };
}
