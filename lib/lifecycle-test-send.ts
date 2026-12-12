/**
 * Safe test-send for the lifecycle emails (day-1, day-3, day-5, day-7) and the 30-day inactivity digest.
 *
 * It can ONLY email one address, LIFECYCLE_TEST_RECIPIENT (hardcoded, the owner's inbox).
 * Any other recipient is rejected before anything is built or sent. It never reads or writes
 * the database, never looks up a real account, and works whatever LIFECYCLE_EMAILS_MODE is,
 * so it can never email a real user. Sample data only.
 *
 * Route: POST /api/cron/lifecycle-emails/test-send?kind=day1|day3|day5|day7|digest|all
 * (Authorization: Bearer $CRON_SECRET).
 */
import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  LIFECYCLE_POLICY,
  LIFECYCLE_TEST_RECIPIENT,
  buildLifecycleEmail,
  lifecycleAppUrl,
  type LifecycleKind,
} from '@/lib/lifecycle-emails';
import { INACTIVITY_DIGEST_POLICY, buildInactivityDigestEmail } from '@/lib/inactivity-digest';
import { sendEmailNotification } from '@/lib/notifications';

export type LifecycleTestKind = LifecycleKind | 'inactivity_digest';
export const LIFECYCLE_TEST_KINDS: readonly LifecycleTestKind[] = [
  'day1_first_estimate',
  'day3_tip',
  'day5_getting_paid',
  'day7_next_steps',
  'inactivity_digest',
];

const KIND_ALIASES: Record<string, LifecycleTestKind[]> = {
  day1: ['day1_first_estimate'],
  day1_first_estimate: ['day1_first_estimate'],
  day3: ['day3_tip'],
  day3_tip: ['day3_tip'],
  day5: ['day5_getting_paid'],
  day5_getting_paid: ['day5_getting_paid'],
  day7: ['day7_next_steps'],
  day7_next_steps: ['day7_next_steps'],
  digest: ['inactivity_digest'],
  inactivity_digest: ['inactivity_digest'],
  all: [...LIFECYCLE_TEST_KINDS],
};

/** A fixed, made-up account id: the test unsubscribe link points at nobody real. */
export const SAMPLE_USER_ID = '00000000-0000-4000-8000-000000000000';

export type TestSender = (
  to: string,
  subject: string,
  text: string,
  options: { html: string; from: string; replyTo: string }
) => Promise<{ ok: boolean; id?: string; error?: string }>;

export type TestSendResult = {
  kind: LifecycleTestKind;
  ok: boolean;
  subject: string;
  id?: string;
  error?: string;
};

export function isAllowedTestRecipient(to: unknown): boolean {
  return String(to ?? '').trim().toLowerCase() === LIFECYCLE_TEST_RECIPIENT;
}

export function parseTestKinds(raw: string | null | undefined): LifecycleTestKind[] | null {
  return KIND_ALIASES[String(raw || 'all').trim().toLowerCase()] ?? null;
}

export function buildTestEmail(kind: LifecycleTestKind, now: Date, appUrl?: string) {
  if (kind === 'inactivity_digest') {
    const mail = buildInactivityDigestEmail(
      [
        {
          user_id: SAMPLE_USER_ID,
          full_name: 'Sample Contractor',
          company: 'Sample Roofing LLC',
          email: 'sample.contractor@example.com',
          last_active_at: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString(),
        },
        {
          user_id: '00000000-0000-4000-8000-000000000001',
          full_name: 'Another Sample',
          company: 'Sample Plumbing Co',
          email: 'another.sample@example.com',
          last_active_at: new Date(now.getTime() - 34 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      now
    );
    const note = 'TEST SEND: sample accounts only. No real account is listed and nothing was deleted.';
    return {
      subject: `[TEST] ${mail.subject}`,
      text: `${note}\n\n${mail.text}`,
      html: mail.html.replace(
        '<div style="padding:24px">',
        `<div style="padding:24px"><p style="margin:0 0 16px;padding:10px 12px;background:#fef3c7;color:#92400e;border-radius:8px;font-size:13px">${note}</p>`
      ),
      from: INACTIVITY_DIGEST_POLICY.from,
      replyTo: INACTIVITY_DIGEST_POLICY.replyTo,
    };
  }
  const mail = buildLifecycleEmail(kind, {
    name: 'Nathan',
    userId: SAMPLE_USER_ID,
    appUrl: appUrl || lifecycleAppUrl(),
    test: true,
  });
  return {
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    from: LIFECYCLE_POLICY.from,
    replyTo: LIFECYCLE_POLICY.replyTo,
  };
}

/**
 * Builds and sends the requested sample emails to the allowlisted address. `to` defaults to the
 * allowlisted address; anything else throws before any email is built.
 */
export async function sendLifecycleTestEmails(opts: {
  kinds: LifecycleTestKind[];
  to?: string | null;
  send?: TestSender;
  now?: Date;
  appUrl?: string;
}): Promise<TestSendResult[]> {
  const to = opts.to == null || String(opts.to).trim() === '' ? LIFECYCLE_TEST_RECIPIENT : opts.to;
  if (!isAllowedTestRecipient(to)) {
    throw new Error('Test sends can only go to the owner address.');
  }
  const send: TestSender =
    opts.send ?? ((addr, subject, text, o) => sendEmailNotification(addr, subject, text, o));
  const now = opts.now ?? new Date();
  const out: TestSendResult[] = [];
  for (const kind of opts.kinds) {
    const mail = buildTestEmail(kind, now, opts.appUrl);
    // Always the constant, never the caller's string.
    const res = await send(LIFECYCLE_TEST_RECIPIENT, mail.subject, mail.text, {
      html: mail.html,
      from: mail.from,
      replyTo: mail.replyTo,
    });
    out.push({ kind, ok: res.ok, subject: mail.subject, id: res.id, error: res.error });
  }
  return out;
}

function authorized(request: NextRequest, secret: string): boolean {
  const got = Buffer.from(String(request.headers.get('authorization') || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function handleLifecycleTestSend(request: NextRequest): Promise<NextResponse> {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (!cronSecret) return NextResponse.json({ error: 'CRON_SECRET is not configured.' }, { status: 503 });
  if (!authorized(request, cronSecret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const to = request.nextUrl.searchParams.get('to');
  if (to != null && to.trim() !== '' && !isAllowedTestRecipient(to)) {
    return NextResponse.json({ error: 'Test sends can only go to the owner address.' }, { status: 400 });
  }
  const kinds = parseTestKinds(request.nextUrl.searchParams.get('kind'));
  if (!kinds) {
    return NextResponse.json({ error: 'kind must be day1, day3, day5, day7, digest, or all.' }, { status: 400 });
  }
  const results = await sendLifecycleTestEmails({ kinds, to });
  return NextResponse.json({
    ok: results.every((r) => r.ok),
    recipient: 'owner',
    sentAt: new Date().toISOString(),
    results,
  });
}
