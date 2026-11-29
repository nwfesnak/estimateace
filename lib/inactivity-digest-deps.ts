/**
 * Production wiring for runInactivityDigest: Supabase (service role) + Resend.
 * Never deletes rows, auth users, or storage objects.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmailNotification } from '@/lib/notifications';
import {
  INACTIVITY_DIGEST_POLICY,
  type DigestCandidate,
  type DigestReportRow,
} from '@/lib/inactivity-digest';
import type { InactivityDigestDeps } from '@/lib/inactivity-digest-runner';

export function buildInactivityDigestDeps(admin: SupabaseClient): InactivityDigestDeps {
  return {
    now: () => new Date(),

    listCandidates: async () => {
      const { data, error } = await admin.rpc('inactivity_digest_candidates', {
        p_min_inactive_days: INACTIVITY_DIGEST_POLICY.afterDays,
      });
      if (error) throw new Error(`candidates: ${error.message}`);
      return (data || []) as DigestCandidate[];
    },

    listReported: async () => {
      const { data, error } = await admin
        .from('inactivity_digest_log')
        .select('user_id, last_active_at, reported_at')
        .limit(10000);
      if (error) throw new Error(`log: ${error.message}`);
      return (data || []) as DigestReportRow[];
    },

    sendDigest: async (recipients, mail, idempotencyKey) => {
      let anyOk = false;
      let id: string | undefined;
      const errors: string[] = [];
      for (const to of recipients) {
        const sent = await sendEmailNotification(to, mail.subject, mail.text, {
          html: mail.html,
          from: INACTIVITY_DIGEST_POLICY.from,
          replyTo: INACTIVITY_DIGEST_POLICY.replyTo,
          idempotencyKey: `${idempotencyKey}/${to}`,
        });
        if (sent.ok) {
          anyOk = true;
          id = sent.id || id;
        } else {
          errors.push(`${to}: ${sent.error || 'send failed'}`);
        }
      }
      if (!anyOk) return { ok: false, error: errors.join(' · ') || 'send failed' };
      return { ok: true, id, error: errors.length ? errors.join(' · ') : undefined };
    },

    recordReported: async (accounts, emailId, reportedAt) => {
      if (!accounts.length) return;
      const rows = accounts.map((c) => ({
        user_id: c.user_id,
        last_active_at: c.last_active_at,
        reported_at: reportedAt,
        email_id: emailId,
      }));
      const { error } = await admin.from('inactivity_digest_log').upsert(rows, {
        onConflict: 'user_id,last_active_at',
        ignoreDuplicates: true,
      });
      if (error) throw new Error(`log insert: ${error.message}`);
    },
  };
}
