-- ============================================================================
-- EstimateAce — 30-day inactivity admin digest (2026-11-29)
--
-- Replaces inactive-trial account deletion. Daily cron
-- /api/cron/inactivity-digest (also mounted at /api/cron/trial-inactivity so
-- the existing Vercel schedule cannot delete anyone after this code is
-- deployed).
--
-- When an account newly crosses 30 days without activity, operators are
-- emailed once for that inactivity streak (name, company, email, last active).
-- Nothing is deleted. Signing in starts a new streak, which can be reported
-- again if the account later crosses 30 days.
--
-- This file creates:
--   * inactivity_digest_log — one row per reported streak (user id + the
--     last_active_at used as the streak anchor + email id). No other PII.
--   * inactivity_digest_candidates() — service-role-only list of owner
--     accounts (trialing or paid) past the inactivity threshold, with name,
--     company, email, and last activity. last_active_at is the latest of
--     auth.users.created_at, last_sign_in_at, and auth.sessions updated_at /
--     refreshed_at.
--
-- NOT applied automatically. Run in the Supabase SQL editor (production)
-- before the cron can record or send. Safe to re-run. Additive only
-- (new table + new function); does not drop or alter existing objects.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.inactivity_digest_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- No FK: the row is an audit trail and must not block or cascade.
  user_id UUID NOT NULL,
  last_active_at TIMESTAMPTZ NOT NULL,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  email_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, last_active_at)
);

CREATE INDEX IF NOT EXISTS inactivity_digest_log_user_idx
  ON public.inactivity_digest_log (user_id, reported_at DESC);

ALTER TABLE public.inactivity_digest_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inactivity_digest_log FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.inactivity_digest_candidates(
  p_min_inactive_days INTEGER DEFAULT 30
)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  full_name TEXT,
  company TEXT,
  last_active_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  WITH activity AS (
    SELECT u.id,
           GREATEST(
             u.created_at,
             COALESCE(u.last_sign_in_at, u.created_at),
             COALESCE((SELECT max(GREATEST(s.updated_at,
                                           COALESCE(s.refreshed_at AT TIME ZONE 'UTC', s.updated_at)))
                       FROM auth.sessions s WHERE s.user_id = u.id), u.created_at)
           ) AS last_active_at
    FROM auth.users u
  )
  SELECT u.id,
         u.email::TEXT,
         COALESCE(
           NULLIF(u.raw_user_meta_data->>'full_name', ''),
           NULLIF(u.raw_user_meta_data->>'name', ''),
           NULLIF(settings.profile->>'name', ''),
           ''
         )::TEXT,
         COALESCE(
           NULLIF(settings.profile->>'company', ''),
           NULLIF(u.raw_user_meta_data->>'company', ''),
           ''
         )::TEXT,
         a.last_active_at
  FROM auth.users u
  JOIN public.subscriptions sub ON sub.user_id = u.id
  JOIN activity a ON a.id = u.id
  LEFT JOIN public.estimates settings
    ON settings.id = ('SETTINGS-' || u.id::TEXT)
   AND settings.user_id = u.id
  WHERE sub.account_closes_at IS NULL
    AND u.deleted_at IS NULL
    AND a.last_active_at <= now() - make_interval(days => GREATEST(p_min_inactive_days, 1))
  ORDER BY a.last_active_at ASC
  LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.inactivity_digest_candidates(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inactivity_digest_candidates(INTEGER) TO service_role;
