-- ============================================================================
-- EstimateAce — lifecycle emails (day-1 nudge, day-3 tip) (2026-12-05)
--
-- NOT APPLIED. Review, then run once in the Supabase SQL editor (production
-- project jiujzujkednnkjymawdk) BEFORE deploying the matching app code.
-- Safe to re-run. Additive only: new columns, one new table, one new function.
-- Nothing is dropped, altered in meaning, or deleted, and no existing row is
-- rewritten.
--
-- Used by:
--   * /api/cron/lifecycle-emails        (daily; dry-run unless LIFECYCLE_EMAILS_MODE=send)
--   * /api/lifecycle/unsubscribe        (signed opt-out link in each email)
--   * /api/documents/send               (stamps first_document_sent_at on the first send)
--
-- What it creates
--   1. subscriptions.first_document_sent_at — set once, by the server, the first time the
--      account successfully sends an estimate or invoice. Until now a send was not recorded
--      anywhere. Accounts that sent before this ships stay NULL; that is harmless because
--      the emails only target accounts created after LIFECYCLE_EMAILS_START_AT.
--   2. subscriptions.lifecycle_opted_out_at — set when the person uses the unsubscribe link.
--   3. lifecycle_email_log — one row per (user, kind) claimed for sending. The UNIQUE key
--      is what makes sends idempotent. Service-role only (RLS on, no policies).
--   4. lifecycle_email_candidates() — service-role-only list of recent owner accounts
--      (name, email, created_at, opt-out and first-send markers). Reads auth.users;
--      excludes crew logins, unconfirmed emails, closing and deleted accounts.
-- ============================================================================

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS first_document_sent_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lifecycle_opted_out_at  TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.lifecycle_email_log (
  user_id    UUID        NOT NULL,   -- no FK: audit trail, must never block or cascade
  kind       TEXT        NOT NULL CHECK (kind IN ('day1_first_estimate', 'day3_tip')),
  status     TEXT        NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed')),
  email_id   TEXT,
  error      TEXT,
  attempts   INTEGER     NOT NULL DEFAULT 1,   -- sends attempted so far; failed rows are retried up to 3
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ,
  PRIMARY KEY (user_id, kind)
);

ALTER TABLE public.lifecycle_email_log ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.lifecycle_email_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lifecycle_email_log FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.lifecycle_email_candidates(
  p_start_at       TIMESTAMPTZ,
  p_max_age_hours  INTEGER DEFAULT 168
)
RETURNS TABLE (
  user_id                UUID,
  email                  TEXT,
  full_name              TEXT,
  company                TEXT,
  created_at             TIMESTAMPTZ,
  first_document_sent_at TIMESTAMPTZ,
  lifecycle_opted_out_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT u.id,
         u.email::TEXT,
         COALESCE(
           NULLIF(u.raw_user_meta_data->>'full_name', ''),
           NULLIF(u.raw_user_meta_data->>'name', ''),
           ''
         )::TEXT,
         COALESCE(NULLIF(u.raw_user_meta_data->>'company', ''), '')::TEXT,
         u.created_at,
         sub.first_document_sent_at,
         sub.lifecycle_opted_out_at
  FROM auth.users u
  JOIN public.subscriptions sub ON sub.user_id = u.id
  WHERE u.created_at >= p_start_at
    AND u.created_at >= now() - make_interval(hours => GREATEST(p_max_age_hours, 24))
    AND u.created_at <= now() - interval '24 hours'
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL
    AND COALESCE(u.raw_app_meta_data->>'is_crew', '') <> 'true'
    AND NOT EXISTS (SELECT 1 FROM public.crew_members cm WHERE cm.crew_user_id = u.id)
    AND sub.account_closes_at IS NULL
  ORDER BY u.created_at ASC
  LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.lifecycle_email_candidates(TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lifecycle_email_candidates(TIMESTAMPTZ, INTEGER) TO service_role;
