-- ============================================================================
-- EA credit wallet (monthly AI credits) + one-time credit / receptionist-minute packs.
-- ADDITIVE ONLY. NOT applied automatically.
-- Needs Nathan's approval before running on production (Supabase SQL editor).
--
-- Creates (nothing existing is altered, no rows are changed or deleted):
--   ai_usage_monthly          per workspace owner, per period, per wallet:
--                               feature = 'ai_credits'           EA credits used + credits added by packs
--                               feature = 'receptionist_minutes' bonus minutes from the +50 min pack
--   ai_pack_purchases         one row per paid Stripe Checkout session (idempotency key)
--   ai_usage_reserve(...)     atomically take N credits if used + N <= monthly credits + bonus
--   ai_usage_refund(...)      give credits back when the AI call failed
--   ai_pack_grant(...)        idempotent: record a paid pack once, add its credits / minutes
--
-- The monthly credit amount (1,000 paid / 400 trial) is passed in by the app on every
-- reserve, so changing it never needs a migration.
--
-- Until this file is applied the app keeps working: the code detects the missing
-- tables / functions and does NOT enforce the credit wallet (it logs a warning).
-- The existing per-day abuse caps (300 AI requests, 30 renders, 500 translations)
-- keep applying either way. Server-only (service_role). Rows cascade with the auth user.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_usage_monthly (
  user_id       UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period_start  DATE        NOT NULL,
  feature       TEXT        NOT NULL CHECK (feature IN ('ai_credits', 'receptionist_minutes')),
  used          INTEGER     NOT NULL DEFAULT 0 CHECK (used >= 0),
  bonus         INTEGER     NOT NULL DEFAULT 0 CHECK (bonus >= 0),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period_start, feature)
);

CREATE TABLE IF NOT EXISTS public.ai_pack_purchases (
  stripe_checkout_session_id TEXT        PRIMARY KEY,
  user_id                    UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pack_key                   TEXT        NOT NULL,
  period_start               DATE        NOT NULL,
  credits                    JSONB       NOT NULL,
  amount_cents               INTEGER,
  stripe_payment_intent_id   TEXT,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_pack_purchases_user_idx
  ON public.ai_pack_purchases (user_id, created_at DESC);

ALTER TABLE public.ai_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_pack_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_usage_monthly FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ai_pack_purchases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_usage_monthly TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_pack_purchases TO service_role;

-- Take p_count credits if they fit under p_included (monthly credits) + bonus. Returns the row after.
CREATE OR REPLACE FUNCTION public.ai_usage_reserve(
  p_user_id      UUID,
  p_period_start DATE,
  p_feature      TEXT,
  p_included     INTEGER,
  p_count        INTEGER
)
RETURNS TABLE (allowed BOOLEAN, used INTEGER, bonus INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n  INTEGER := greatest(1, coalesce(p_count, 1));
  v_ok INTEGER;
BEGIN
  INSERT INTO public.ai_usage_monthly (user_id, period_start, feature)
  VALUES (p_user_id, p_period_start, p_feature)
  ON CONFLICT (user_id, period_start, feature) DO NOTHING;

  UPDATE public.ai_usage_monthly AS u
     SET used = u.used + v_n, updated_at = now()
   WHERE u.user_id = p_user_id AND u.period_start = p_period_start AND u.feature = p_feature
     AND u.used + v_n <= greatest(0, p_included) + u.bonus;
  GET DIAGNOSTICS v_ok = ROW_COUNT;

  RETURN QUERY
  SELECT v_ok > 0, u.used, u.bonus
    FROM public.ai_usage_monthly u
   WHERE u.user_id = p_user_id AND u.period_start = p_period_start AND u.feature = p_feature;
END;
$$;

-- Give back credits from a failed AI call (never below zero).
CREATE OR REPLACE FUNCTION public.ai_usage_refund(
  p_user_id      UUID,
  p_period_start DATE,
  p_feature      TEXT,
  p_count        INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used INTEGER;
BEGIN
  UPDATE public.ai_usage_monthly AS u
     SET used = greatest(0, u.used - greatest(1, coalesce(p_count, 1))), updated_at = now()
   WHERE u.user_id = p_user_id AND u.period_start = p_period_start AND u.feature = p_feature
  RETURNING u.used INTO v_used;
  RETURN coalesce(v_used, 0);
END;
$$;

-- Record one paid pack (idempotent on the Checkout Session id) and add its units to
-- `bonus` for the given period. p_credits = {"ai_credits": 500} or {"receptionist_minutes": 50}.
-- Returns true only the first time a session is granted (Stripe retries are no-ops).
CREATE OR REPLACE FUNCTION public.ai_pack_grant(
  p_session_id        TEXT,
  p_user_id           UUID,
  p_pack_key          TEXT,
  p_period_start      DATE,
  p_credits           JSONB,
  p_amount_cents      INTEGER,
  p_payment_intent_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted INTEGER;
  v_key TEXT;
  v_units INTEGER;
BEGIN
  INSERT INTO public.ai_pack_purchases (
    stripe_checkout_session_id, user_id, pack_key, period_start, credits, amount_cents, stripe_payment_intent_id)
  VALUES (p_session_id, p_user_id, p_pack_key, p_period_start, p_credits, p_amount_cents, p_payment_intent_id)
  ON CONFLICT (stripe_checkout_session_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN false;
  END IF;

  FOR v_key, v_units IN SELECT key, (value)::INTEGER FROM jsonb_each_text(p_credits) LOOP
    IF v_units > 0 THEN
      INSERT INTO public.ai_usage_monthly AS u (user_id, period_start, feature, bonus)
      VALUES (p_user_id, p_period_start, v_key, v_units)
      ON CONFLICT (user_id, period_start, feature) DO UPDATE
        SET bonus = u.bonus + EXCLUDED.bonus, updated_at = now();
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.ai_usage_reserve(UUID, DATE, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_usage_refund(UUID, DATE, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_pack_grant(TEXT, UUID, TEXT, DATE, JSONB, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_usage_reserve(UUID, DATE, TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_usage_refund(UUID, DATE, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_pack_grant(TEXT, UUID, TEXT, DATE, JSONB, INTEGER, TEXT) TO service_role;

COMMIT;
