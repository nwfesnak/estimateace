# Lifecycle emails (day-1 nudge, day-3 tip, day-5 and day-7 video follow-ups)

Four onboarding emails for brand-new accounts, sent from `EstimateAce <admin@estimateace.com>` through the
existing Resend helper (`sendEmailNotification`). **Off by default.**

| Email | Sent | Skipped when |
|-------|------|--------------|
| `day1_first_estimate` "Send your first estimate in 5 minutes" | account age 24h to 72h | account has sent any estimate/invoice, opted out, created before the start date |
| `day3_tip` "A quick tip: keep estimates simple, then send invoices the same way" | account age 72h to 120h | same |
| `day5_getting_paid` "Getting paid: your estimates list and client payments" | account age 120h to 168h | opted out, created before the start date. **Sent even if the account already sent an estimate/invoice** (Nathan, 2026-12-12) |
| `day7_next_steps` "Next steps: scheduling, recurring charges, and crew" | account age 168h to 240h | same |

The day-5 and day-7 emails are the video follow-ups from the onboarding series (copy approved by Nathan
2026-12-12). They need `supabase/lifecycle-emails-onboarding-series-2026-12.sql` applied first (it widens the
`lifecycle_email_log.kind` check); without it they cannot be claimed and are never sent. Windows never overlap, so
nobody gets two lifecycle emails in one run.

Only the exact value `send` turns sending on. Anything else is a dry run (nothing is sent or written; the cron
response and log list who WOULD get what, as short ids, never email addresses).

## Turn it on (Nathan, Vercel Production env, then redeploy)

1. Run `supabase/lifecycle-emails-2026-12.sql` once in the Supabase SQL editor (additive; safe to re-run).
   **Run it before the deploy** so the first-send marker starts recording right away.
2. `LIFECYCLE_EMAILS_START_AT=<ISO time>`, e.g. `2026-12-10T00:00:00Z`. Only accounts created at or after
   this are ever emailed. Unset or invalid means nobody is eligible. Set it to the moment you enable it so no
   existing account (including the Nov 28 promo signups) gets anything.
3. Optional dry run first: leave `LIFECYCLE_EMAILS_MODE` unset and call
   `GET /api/cron/lifecycle-emails` with `Authorization: Bearer $CRON_SECRET`. Add `?dryRun=1` to force a dry
   run even in send mode.
4. `LIFECYCLE_EMAILS_MODE=send` to go live. Remove it (or set anything else) to stop.

Already required and already set in production: `CRON_SECRET`, `RESEND_API_KEY`, `CLIENT_ACTION_SECRET`
(signs the unsubscribe link), `NEXT_PUBLIC_APP_URL`.

## How it stays safe

* One Vercel cron, once a day (`30 14 * * *`, about 9:30 AM ET), `Authorization: Bearer $CRON_SECRET`.
* Idempotent: `lifecycle_email_log` has `PRIMARY KEY (user_id, kind)`. A row is claimed before sending, and
  Resend gets `Idempotency-Key: lifecycle/<kind>/<user id>`. A send that Resend rejected is recorded
  (`status = 'failed'`, with the error, `attempts` counted) and retried on the next daily run, up to 3 attempts in
  total and only while the account is still inside that email's age window (retries use their own
  `.../retry<N>` key and take over the failed row with a compare-and-set, so overlapping runs cannot both retry).
  A claim whose outcome is unknown (`status = 'sending'`, for example a crash mid-send) is never retried, so nobody
  is emailed twice.
* Re-checks opt-out and first-send on a fresh read right before each send.
* Hard cap of 100 emails per run.
* Opt-out: every email has a signed "Unsubscribe" link plus `List-Unsubscribe` / `List-Unsubscribe-Post`
  headers (one-click). `GET /api/lifecycle/unsubscribe?t=...` shows a confirm button (so link scanners cannot
  opt anyone out); `POST` records `subscriptions.lifecycle_opted_out_at`. The link does not expire.
* "Sent an estimate": `/api/documents/send` now stamps `subscriptions.first_document_sent_at` (once, best
  effort, after a successful send). Before this change a send was not recorded anywhere.
* Never deletes or edits user data.


## Postal address (CAN-SPAM)

Every day-1 and day-3 email footer (HTML and plain text) includes the public EstimateAce
mailing address:

`EstimateAce, 631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117`

The address is the shared `COMPANY_POSTAL_ADDRESS` constant in `lib/company-address.ts`.
## 30-day inactivity alert to Nathan

Already in the repo and not changed here: `/api/cron/inactivity-digest` (daily, 15:00 UTC) emails
`admin@estimateace.com` and `nwfesnak@gmail.com` a list of accounts that newly crossed 30 days inactive, once per
inactivity streak. It never deletes anything. See `supabase/inactivity-digest-2026-11.sql`.

## Postal address

Every email ends with the EstimateAce business mailing address from `lib/company-address.ts` (the virtual
mailbox, never a home address), in both the HTML and plain-text versions.

## Test-send (owner inbox only)

`POST /api/cron/lifecycle-emails/test-send?kind=day1|day3|digest|all` with `Authorization: Bearer $CRON_SECRET`.
It can only ever email `nwfesnak@gmail.com` (hardcoded in `LIFECYCLE_TEST_RECIPIENT`; a `to=` for anything else
is rejected with 400 before anything is built). It sends sample content only (a made-up account, a sample unsubscribe
link, a digest listing two made-up accounts), subjects start with `[TEST] `, it never touches the database, and it
works whatever `LIFECYCLE_EMAILS_MODE` is, so it can never reach a real user. It does not need the migration.

## Test

`npm run test:lifecycle-emails` (all providers mocked; nothing is sent).
