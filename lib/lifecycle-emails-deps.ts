/**
 * Production wiring for runLifecycleEmails: Supabase (service role) + Resend.
 * Never deletes rows, auth users, or storage objects. Writes only to
 * lifecycle_email_log (and only in send mode).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmailNotification } from '@/lib/notifications';
import { LIFECYCLE_POLICY, type LifecycleCandidate, type LifecycleLogRow } from '@/lib/lifecycle-emails';
import type { LifecycleEmailsDeps } from '@/lib/lifecycle-emails-runner';

const CHUNK = 100;

export function buildLifecycleEmailsDeps(admin: SupabaseClient): LifecycleEmailsDeps {
  return {
    now: () => new Date(),

    listCandidates: async (startAt) => {
      const { data, error } = await admin.rpc('lifecycle_email_candidates', {
        p_start_at: startAt.toISOString(),
        // Covers the longest email window (day 7 follow-up: up to 240h).
        p_max_age_hours: 240,
      });
      if (error) throw new Error(`candidates: ${error.message}`);
      return (data || []) as LifecycleCandidate[];
    },

    listLog: async (userIds) => {
      const rows: LifecycleLogRow[] = [];
      for (let i = 0; i < userIds.length; i += CHUNK) {
        const { data, error } = await admin
          .from('lifecycle_email_log')
          .select('user_id, kind, status, attempts')
          .in('user_id', userIds.slice(i, i + CHUNK));
        if (error) throw new Error(`log: ${error.message}`);
        rows.push(...((data || []) as LifecycleLogRow[]));
      }
      return rows;
    },

    recheck: async (userId) => {
      const { data, error } = await admin
        .from('subscriptions')
        .select('first_document_sent_at, lifecycle_opted_out_at')
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !data) return null;
      const row = data as { first_document_sent_at?: string | null; lifecycle_opted_out_at?: string | null };
      return { optedOut: Boolean(row.lifecycle_opted_out_at), sentDocument: Boolean(row.first_document_sent_at) };
    },

    claim: async (userId, kind, priorAttempts) => {
      if (priorAttempts > 0) {
        // Retry of a failed send: take over the row only if it is still the same failed
        // attempt, so two overlapping runs can never both retry.
        const { data, error: takeErr } = await admin
          .from('lifecycle_email_log')
          .update({
            status: 'sending',
            attempts: priorAttempts + 1,
            claimed_at: new Date().toISOString(),
            error: null,
          })
          .eq('user_id', userId)
          .eq('kind', kind)
          .eq('status', 'failed')
          .eq('attempts', priorAttempts)
          .select('user_id');
        if (takeErr) {
          console.warn('lifecycle retry claim failed:', takeErr.message);
          return 'unavailable';
        }
        return Array.isArray(data) && data.length > 0 ? 'claimed' : 'already';
      }
      const { error } = await admin
        .from('lifecycle_email_log')
        .insert({ user_id: userId, kind, status: 'sending', attempts: 1 });
      if (!error) return 'claimed';
      if ((error as { code?: string }).code === '23505') return 'already';
      console.warn('lifecycle claim failed:', error.message);
      return 'unavailable';
    },

    send: async (to, mail, idempotencyKey) =>
      sendEmailNotification(to, mail.subject, mail.text, {
        html: mail.html,
        from: LIFECYCLE_POLICY.from,
        replyTo: LIFECYCLE_POLICY.replyTo,
        idempotencyKey,
        headers: {
          'List-Unsubscribe': `<${mail.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),

    recordResult: async (userId, kind, result, at) => {
      const { error } = await admin
        .from('lifecycle_email_log')
        .update(
          result.ok
            ? { status: 'sent', email_id: result.emailId || null, sent_at: at, error: null }
            : { status: 'failed', error: String(result.error || 'send failed').slice(0, 500) }
        )
        .eq('user_id', userId)
        .eq('kind', kind);
      if (error) throw new Error(error.message);
    },
  };
}
