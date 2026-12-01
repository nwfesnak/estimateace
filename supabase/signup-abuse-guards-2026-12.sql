-- ============================================================================
-- EstimateAce — signup anti-abuse guards (2026-12)
-- Nathan approved building this 2026-12-01 5:03 PM ET ("build the 4 recommended spam
-- fixes plus the 7-day 100 credit limit and block repeat trials after delete").
--
--   1. trial_identity_history: sha256 hashes of normalized emails / E.164 phones that
--      already had a free trial. Kept when an account is deleted, so delete + re-sign-up
--      gets no second free trial. No raw emails or phone numbers are stored.
--      Normalization (must match lib/signup-guard.ts; scripts/test-signup-guard.test.mjs
--      runs both against the same cases):
--        email: lower(trim), "+tag" dropped, gmail.com/googlemail.com dots dropped
--               and domain folded to gmail.com
--        phone: digits only; 10 → +1XXXXXXXXXX, 11 starting with 1 → +1..., ≥11 → +...
--        hash = sha256('ea-trial:v1:<email|phone>:<normalized>') as lowercase hex
--   2. promo_threshold_alerts: one row per (promo, threshold) alert already emailed to
--      the owner (the "15 of 20 6-month spots claimed" email fires once).
--   3. Backfill: every existing account that already had a free trial (app trial end,
--      Stripe subscription, or a promo spot) is recorded now.
--
-- The per-IP signup limit needs no schema change (uses public.rate_limit_hit).
--
-- Service role only: RLS on, no policies, privileges revoked from anon/authenticated.
--
-- NOT APPLIED. Run in the Supabase SQL Editor (production) only after Nathan approves.
-- Until it runs the app fails OPEN: trials work as before (no repeat-trial block) and
-- the 15-spot email is not sent. Safe to re-run.
--
-- Rollback (removes the guards; the app goes back to failing open):
--   DROP TABLE IF EXISTS public.promo_threshold_alerts;
--   DROP TABLE IF EXISTS public.trial_identity_history;
--   DROP FUNCTION IF EXISTS public.trial_identity_hash(TEXT, TEXT);
--   DROP FUNCTION IF EXISTS public.trial_identity_email_key(TEXT);
--   DROP FUNCTION IF EXISTS public.trial_identity_phone_key(TEXT);
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.trial_identity_history (
  identity_hash TEXT PRIMARY KEY CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
  kind TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  -- Account that first used the trial. No FK: the row must outlive the account.
  first_user_id UUID,
  offer TEXT CHECK (offer IS NULL OR char_length(offer) <= 40),
  first_trial_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trial_identity_history_user_idx
  ON public.trial_identity_history (first_user_id);

ALTER TABLE public.trial_identity_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trial_identity_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trial_identity_history TO service_role;

CREATE TABLE IF NOT EXISTS public.promo_threshold_alerts (
  promo TEXT NOT NULL REFERENCES public.promo_limits(promo),
  threshold INTEGER NOT NULL CHECK (threshold > 0),
  claimed_at_send INTEGER,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (promo, threshold)
);

ALTER TABLE public.promo_threshold_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.promo_threshold_alerts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.promo_threshold_alerts TO service_role;

-- Normalization helpers (mirror lib/signup-guard.ts). Used by the backfill below and
-- available for one-off checks in the SQL editor.
CREATE OR REPLACE FUNCTION public.trial_identity_email_key(p_email TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_email TEXT := lower(btrim(coalesce(p_email, '')));
  v_local TEXT;
  v_domain TEXT;
BEGIN
  IF v_email !~ '^[^@]+@[^@]+$' THEN
    RETURN NULL;
  END IF;
  v_local := split_part(split_part(v_email, '@', 1), '+', 1);
  v_domain := split_part(v_email, '@', 2);
  IF v_domain IN ('gmail.com', 'googlemail.com') THEN
    v_local := replace(v_local, '.', '');
    v_domain := 'gmail.com';
  END IF;
  IF v_local = '' THEN
    RETURN NULL;
  END IF;
  RETURN v_local || '@' || v_domain;
END;
$$;

CREATE OR REPLACE FUNCTION public.trial_identity_phone_key(p_phone TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_digits TEXT := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
BEGIN
  IF length(v_digits) = 10 THEN
    RETURN '+1' || v_digits;
  ELSIF length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN
    RETURN '+' || v_digits;
  ELSIF length(v_digits) >= 11 THEN
    RETURN '+' || v_digits;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.trial_identity_hash(p_kind TEXT, p_key TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_key IS NULL THEN NULL
    ELSE encode(pg_catalog.sha256(convert_to('ea-trial:v1:' || p_kind || ':' || p_key, 'UTF8')), 'hex')
  END;
$$;

REVOKE ALL ON FUNCTION public.trial_identity_email_key(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trial_identity_phone_key(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trial_identity_hash(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_identity_email_key(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.trial_identity_phone_key(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.trial_identity_hash(TEXT, TEXT) TO service_role;

-- Backfill: accounts that already had a free trial.
WITH had_trial AS (
  SELECT
    u.id AS user_id,
    u.email,
    u.raw_user_meta_data ->> 'phone' AS phone,
    COALESCE(
      (SELECT r.promo FROM public.promo_redemptions r WHERE r.user_id = u.id LIMIT 1),
      CASE WHEN s.stripe_subscription_id IS NOT NULL THEN 'card' ELSE 'trial' END
    ) AS offer,
    COALESCE(s.created_at, u.created_at) AS started_at
  FROM auth.users u
  LEFT JOIN public.subscriptions s ON s.user_id = u.id
  WHERE s.trial_ends_at IS NOT NULL
     OR s.stripe_subscription_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.promo_redemptions r WHERE r.user_id = u.id)
),
identities AS (
  SELECT user_id, offer, started_at, 'email'::TEXT AS kind,
         public.trial_identity_hash('email', public.trial_identity_email_key(email)) AS identity_hash
  FROM had_trial
  UNION ALL
  SELECT user_id, offer, started_at, 'phone'::TEXT AS kind,
         public.trial_identity_hash('phone', public.trial_identity_phone_key(phone)) AS identity_hash
  FROM had_trial
)
INSERT INTO public.trial_identity_history (identity_hash, kind, first_user_id, offer, first_trial_at)
SELECT DISTINCT ON (identity_hash) identity_hash, kind, user_id, offer, started_at
FROM identities
WHERE identity_hash IS NOT NULL
ORDER BY identity_hash, started_at
ON CONFLICT (identity_hash) DO NOTHING;

COMMIT;

-- Check after running:
--   select kind, count(*) from public.trial_identity_history group by 1;
--   select * from public.promo_threshold_alerts;
