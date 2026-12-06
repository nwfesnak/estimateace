/**
 * Lifecycle emails for brand-new accounts: a day-1 "send your first estimate" nudge and a
 * day-3 tip. Pure logic only (who is eligible, and what the emails say); all I/O lives in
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

export type LifecycleKind = 'day1_first_estimate' | 'day3_tip';
export const LIFECYCLE_KINDS: readonly LifecycleKind[] = ['day1_first_estimate', 'day3_tip'];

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
  } as Record<LifecycleKind, { fromHours: number; toHours: number }>,
  /** Hard cap per daily run, a seatbelt against a bad start date. */
  maxPerRun: 100,
} as const;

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

export type LifecycleLogRow = { user_id: string; kind: string };

export type LifecyclePlanItem = { candidate: LifecycleCandidate; kind: LifecycleKind };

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
  if (c.first_document_sent_at) return null; // already sent an estimate: nothing to nudge
  const ageH = (now.getTime() - created) / HOUR;
  for (const kind of LIFECYCLE_KINDS) {
    const w = LIFECYCLE_POLICY.windows[kind];
    if (ageH >= w.fromHours && ageH < w.toHours) return kind;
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
  const done = new Set(log.map((r) => `${r.user_id}:${r.kind}`));
  const seen = new Set<string>();
  const out: LifecyclePlanItem[] = [];
  for (const c of candidates) {
    if (seen.has(c.user_id)) continue;
    seen.add(c.user_id);
    const kind = dueLifecycleKind(c, now, startAt);
    if (!kind) continue;
    if (done.has(`${c.user_id}:${kind}`)) continue;
    out.push({ candidate: c, kind });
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
  intro: string[];
  stepsTitle?: string;
  steps?: string[];
  outro: string[];
  button: string;
};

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
    outro: ['Questions? Just reply to this email.'],
    button: 'Open EstimateAce',
  },
};

export function buildLifecycleEmail(
  kind: LifecycleKind,
  input: { name?: string | null; userId: string; appUrl?: string }
): { subject: string; text: string; html: string; unsubscribeUrl: string } {
  const copy = COPY[kind];
  const appUrl = (input.appUrl || lifecycleAppUrl()).replace(/\/$/, '');
  const who = firstName(input.name);
  const unsubscribeUrl = lifecycleUnsubscribeUrl(appUrl, input.userId);
  const footer =
    'You are receiving this because you created an EstimateAce account. Not interested in these tips?';

  const text = [
    `Hi ${who},`,
    '',
    ...copy.intro.flatMap((p) => [p, '']),
    ...(copy.stepsTitle ? [copy.stepsTitle] : []),
    ...(copy.steps || []).map((s, i) => `${i + 1}. ${s}`),
    '',
    ...copy.outro.flatMap((p) => [p, '']),
    `${copy.button}: ${appUrl}`,
    '',
    'The EstimateAce team',
    '',
    `${footer} Unsubscribe: ${unsubscribeUrl}`,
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
        ${copy.intro.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join('\n        ')}
        ${copy.stepsTitle ? `<p style="margin:0 0 8px;font-weight:700">${escapeHtml(copy.stepsTitle)}</p>` : ''}
        <ol style="margin:0 0 16px;padding-left:22px">
          ${(copy.steps || []).map((s) => `<li style="margin:0 0 6px">${escapeHtml(s)}</li>`).join('\n          ')}
        </ol>
        ${copy.outro.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join('\n        ')}
        <p style="margin:20px 0">
          <a href="${escapeHtml(appUrl)}"
             style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700">
            ${escapeHtml(copy.button)}
          </a>
        </p>
        <p style="margin:16px 0">The EstimateAce team</p>
        <p style="font-size:12px;color:#94a3b8;margin:0">${escapeHtml(footer)}
          <a href="${escapeHtml(unsubscribeUrl)}" style="color:#64748b">Unsubscribe</a></p>
        ${companyPostalAddressHtml()}
      </div>
    </div>
  `.trim();

  return { subject: copy.subject, text, html, unsubscribeUrl };
}
