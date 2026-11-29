/**
 * Daily runner for the 30-day inactivity admin digest.
 * All I/O goes through deps so the flow is unit-tested with fakes.
 *
 * Sends only when there is at least one newly crossed account. Silent otherwise.
 * Records a log row per account only after the operator email is accepted, so
 * a failed send is retried the next day and a successful send is not repeated
 * for the same inactivity streak.
 *
 * This runner never deletes data.
 */
import {
  buildInactivityDigestEmail,
  selectNewDigestAccounts,
  INACTIVITY_DIGEST_POLICY,
  type DigestCandidate,
  type DigestReportRow,
} from '@/lib/inactivity-digest';

export type InactivityDigestDeps = {
  now: () => Date;
  listCandidates: () => Promise<DigestCandidate[]>;
  listReported: () => Promise<DigestReportRow[]>;
  sendDigest: (
    recipients: readonly string[],
    mail: { subject: string; text: string; html: string },
    idempotencyKey: string
  ) => Promise<{ ok: boolean; id?: string; error?: string }>;
  recordReported: (accounts: DigestCandidate[], emailId: string | null, reportedAt: string) => Promise<void>;
};

export type InactivityDigestReport = {
  dryRun: boolean;
  candidates: number;
  newAccounts: number;
  sent: boolean;
  emailId?: string;
  errors: string[];
  plan: Array<{ user: string; lastActiveAt: string }>;
};

const short = (id: string) => String(id || '').slice(0, 8);

function dayKey(now: Date): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // YYYY-MM-DD in ET
}

export async function runInactivityDigest(
  deps: InactivityDigestDeps,
  opts: { dryRun: boolean }
): Promise<InactivityDigestReport> {
  const now = deps.now();
  const report: InactivityDigestReport = {
    dryRun: opts.dryRun,
    candidates: 0,
    newAccounts: 0,
    sent: false,
    errors: [],
    plan: [],
  };

  const [candidates, reported] = await Promise.all([deps.listCandidates(), deps.listReported()]);
  report.candidates = candidates.length;
  const fresh = selectNewDigestAccounts(candidates, reported, now, INACTIVITY_DIGEST_POLICY.afterDays);
  report.newAccounts = fresh.length;
  report.plan = fresh.map((c) => ({ user: short(c.user_id), lastActiveAt: c.last_active_at }));

  if (!fresh.length) return report;
  if (opts.dryRun) return report;

  const mail = buildInactivityDigestEmail(fresh, now);
  const idempotencyKey = `inactivity-digest/${dayKey(now)}/${fresh.length}/${fresh
    .map((c) => `${c.user_id}:${c.last_active_at}`)
    .sort()
    .join(',')
    .slice(0, 200)}`;
  const sent = await deps.sendDigest(INACTIVITY_DIGEST_POLICY.recipients, mail, idempotencyKey);
  if (!sent.ok) {
    report.errors.push(sent.error || 'digest email failed');
    return report;
  }
  await deps.recordReported(fresh, sent.id || null, now.toISOString());
  report.sent = true;
  report.emailId = sent.id;
  return report;
}
