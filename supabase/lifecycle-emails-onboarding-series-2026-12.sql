-- ============================================================================
-- EstimateAce - lifecycle emails: onboarding series follow-ups (2026-12-12)
--
-- NOT APPLIED. Review, then run once in the Supabase SQL editor (production
-- project jiujzujkednnkjymawdk) BEFORE LIFECYCLE_EMAILS_MODE=send is relied on
-- for the new emails. Run supabase/lifecycle-emails-2026-12.sql first if it has
-- not been applied yet. Safe to re-run.
--
-- What it does
--   lifecycle_email_log.kind has a CHECK constraint that only allows
--   'day1_first_estimate' and 'day3_tip'. The two new onboarding follow-ups
--   ('day5_getting_paid', 'day7_next_steps') are logged in the same table (that
--   is what makes each email go out only once per user), so the constraint must
--   allow them. This swaps the constraint for a wider one. No rows are changed
--   or deleted, no columns change, and every existing row already satisfies the
--   new constraint.
--
-- Until this is applied the new kinds cannot be claimed (the insert is rejected),
-- so the runner fails closed: the day-5 and day-7 emails are simply not sent.
-- ============================================================================

BEGIN;

ALTER TABLE public.lifecycle_email_log
  DROP CONSTRAINT IF EXISTS lifecycle_email_log_kind_check;

ALTER TABLE public.lifecycle_email_log
  ADD CONSTRAINT lifecycle_email_log_kind_check
  CHECK (kind IN ('day1_first_estimate', 'day3_tip', 'day5_getting_paid', 'day7_next_steps'));

COMMIT;
