/**
 * Daily runner for the lifecycle emails. All I/O goes through deps so the flow is
 * unit-tested with fakes.
 *
 *  - dry-run (default): works out who WOULD get what and returns it. No sends, no writes.
 *  - send: for each planned email, (1) re-check the account is still eligible (it may have
 *    opted out or sent an estimate since the list was read), (2) claim a (user, kind) row in
 *    lifecycle_email_log (unique, so a replay or a parallel run can never send twice),
 *    (3) send through Resend with a stable Idempotency-Key, (4) record the result.
 *    Delivery is at-most-once: a failed send is recorded and not retried.
 *
 * This runner never deletes or changes account data.
 */
import {
  LIFECYCLE_POLICY,
  buildLifecycleEmail,
  selectLifecycleSends,
  type LifecycleCandidate,
  type LifecycleKind,
  type LifecycleLogRow,
  type LifecycleMode,
} from '@/lib/lifecycle-emails';

export type LifecycleClaim = 'claimed' | 'already' | 'unavailable';

export type LifecycleEmailsDeps = {
  now: () => Date;
  listCandidates: (startAt: Date) => Promise<LifecycleCandidate[]>;
  listLog: (userIds: string[]) => Promise<LifecycleLogRow[]>;
  /** Fresh read just before sending. Must fail closed (return null) when unsure. */
  recheck: (userId: string) => Promise<{ optedOut: boolean; sentDocument: boolean } | null>;
  claim: (userId: string, kind: LifecycleKind) => Promise<LifecycleClaim>;
  send: (
    to: string,
    mail: { subject: string; text: string; html: string; unsubscribeUrl: string },
    idempotencyKey: string
  ) => Promise<{ ok: boolean; id?: string; error?: string }>;
  recordResult: (
    userId: string,
    kind: LifecycleKind,
    result: { ok: boolean; emailId?: string; error?: string },
    at: string
  ) => Promise<void>;
};

export type LifecycleReport = {
  mode: LifecycleMode;
  startAtConfigured: boolean;
  candidates: number;
  planned: number;
  sent: number;
  failed: number;
  skipped: number;
  capped: boolean;
  errors: string[];
  /** Masked: short id + kind only, never an email address. */
  plan: Array<{ user: string; kind: LifecycleKind }>;
};

const short = (id: string) => String(id || '').slice(0, 8);

export async function runLifecycleEmails(
  deps: LifecycleEmailsDeps,
  opts: { mode: LifecycleMode; startAt: Date | null; appUrl?: string }
): Promise<LifecycleReport> {
  const now = deps.now();
  const report: LifecycleReport = {
    mode: opts.mode,
    startAtConfigured: Boolean(opts.startAt),
    candidates: 0,
    planned: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    capped: false,
    errors: [],
    plan: [],
  };

  // Fail closed: with no start date there is no "new account" and nobody is ever eligible.
  if (!opts.startAt) return report;

  const candidates = await deps.listCandidates(opts.startAt);
  report.candidates = candidates.length;
  const log = candidates.length ? await deps.listLog(candidates.map((c) => c.user_id)) : [];
  let plan = selectLifecycleSends(candidates, log, now, opts.startAt);
  if (plan.length > LIFECYCLE_POLICY.maxPerRun) {
    plan = plan.slice(0, LIFECYCLE_POLICY.maxPerRun);
    report.capped = true;
  }
  report.planned = plan.length;
  report.plan = plan.map((p) => ({ user: short(p.candidate.user_id), kind: p.kind }));

  if (opts.mode !== 'send') return report;

  for (const { candidate, kind } of plan) {
    const fresh = await deps.recheck(candidate.user_id);
    if (!fresh || fresh.optedOut || fresh.sentDocument) {
      report.skipped++;
      continue;
    }
    const claim = await deps.claim(candidate.user_id, kind);
    if (claim !== 'claimed') {
      report.skipped++;
      continue;
    }
    const mail = buildLifecycleEmail(kind, {
      name: candidate.full_name,
      userId: candidate.user_id,
      appUrl: opts.appUrl,
    });
    let result: { ok: boolean; id?: string; error?: string };
    try {
      result = await deps.send(String(candidate.email), mail, `lifecycle/${kind}/${candidate.user_id}`);
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : 'send threw' };
    }
    try {
      await deps.recordResult(
        candidate.user_id,
        kind,
        { ok: result.ok, emailId: result.id, error: result.error },
        now.toISOString()
      );
    } catch (e) {
      report.errors.push(`record ${short(candidate.user_id)}: ${e instanceof Error ? e.message : e}`);
    }
    if (result.ok) report.sent++;
    else {
      report.failed++;
      report.errors.push(`send ${short(candidate.user_id)} ${kind}: ${result.error || 'failed'}`);
    }
  }
  return report;
}
