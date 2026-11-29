-- ============================================================================
-- EstimateAce — signup attribution (2026-11)
--   Which post / ad each signup came from: utm_source, utm_medium, utm_campaign,
--   utm_content and Meta's fbclid, captured on /trial and stored once per account
--   (first write wins). promo = '6mo' | '2mo' | 'standard' so 6-month promo
--   signups can be counted per campaign.
--
-- No personal data (campaign labels + click id only). Values are sanitized and
-- length-capped by the app (lib/signup-attribution.ts) and again by CHECKs here.
-- Service role only, same as promo_redemptions: RLS on, no policies, and all
-- privileges revoked from anon/authenticated. Rows go away with the account
-- (ON DELETE CASCADE + lib/account-purge.ts).
--
-- NOT APPLIED. Run in the Supabase SQL Editor (production) only after approval.
-- Until it runs, the app just skips saving attribution (signup is unaffected).
-- Safe to re-run.
--
-- Example report (6-month signups per ad):
--   select utm_source, utm_campaign, utm_content, count(*)
--   from public.signup_attributions where promo = '6mo'
--   group by 1, 2, 3 order by 4 desc;
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.signup_attributions (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  promo TEXT NOT NULL DEFAULT 'standard'
    CHECK (promo IN ('6mo', '2mo', 'standard')),
  utm_source TEXT CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  utm_medium TEXT CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  utm_campaign TEXT CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 150),
  utm_content TEXT CHECK (utm_content IS NULL OR char_length(utm_content) <= 150),
  fbclid TEXT CHECK (fbclid IS NULL OR char_length(fbclid) <= 255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS signup_attributions_promo_created_idx
  ON public.signup_attributions (promo, created_at DESC);
CREATE INDEX IF NOT EXISTS signup_attributions_campaign_idx
  ON public.signup_attributions (utm_campaign);

ALTER TABLE public.signup_attributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signup_attributions FROM anon, authenticated;
