# Auto welcome email + text on signup (no CRM)

Every new EstimateAce account automatically gets, once:

1. **Email** (Resend) from `EstimateAce <admin@estimateace.com>`, reply-to `admin@estimateace.com`
2. **SMS** (Twilio, existing platform number / Messaging Service), only if a phone number was entered at signup and the number has not opted out with STOP

Both link to the public tutorial videos channel: <https://www.youtube.com/@EstimateAce>
(no login needed, works on any phone). No env var is required; the link is the
`TUTORIAL_VIDEOS_URL` constant in `lib/welcome-onboarding.ts`.

**6-month promo (`?promo=6mo`):** the same one-time send is used, but the email is the
6-month welcome instead of the tutorial email. It explains the 180-day free membership
(no card), that AI Receptionist and extra crew seats are billed separately, that after
6 months the plan is $29.99/mo or $249/yr only if they choose to stay, and that questions
go through Contact Us at <https://app.estimateace.com/contact> (opens Profile → Billing /
Contact Us). It also includes the same YouTube tutorial videos button and link
(<https://www.youtube.com/@EstimateAce>) as the generic welcome. Existing accounts are not emailed retroactively: the send runs only at
signup / first recent confirmation, and only if `welcome_onboarding_sent_at` is still
empty. No new database column or migration is required.

## Where it runs (server-side, covers every signup path)

| Path | Hook |
|------|------|
| `/trial` signup, email confirmation ON (production today): no session at signup | `GET /api/billing/status`, first call after the user confirms their email (recently confirmed, non-crew accounts only; runs in `after()` so it never slows or breaks the response) |
| Signup that returns a session immediately | `POST /api/billing/start-trial` |

Crew logins, unconfirmed emails and accounts confirmed more than 3 days ago are never welcomed.

## Sent only once

`subscriptions.welcome_onboarding_sent_at` (server-only column, added by
`supabase/security-hardening-2026-11b.sql`, already present in production) is claimed
atomically (`UPDATE ... WHERE welcome_onboarding_sent_at IS NULL`) **before** sending, so
retries, replays, parallel requests and re-renders never send twice. Resend also gets an
`Idempotency-Key` (`welcome:<user id>`). Delivery is at-most-once: a provider failure is
logged (`welcome email failed` / `welcome sms failed`) and not retried. Failures never
affect signup or login.

## SMS consent

The `/trial` form only has a phone field; it does **not** capture SMS consent. The text is
a one-time transactional welcome that includes "Reply STOP to opt out", it is skipped when
`sms_opt_ins` shows the number opted out, and it counts against the per-account daily send
caps. If you want explicit consent, add a disclosure/checkbox next to the phone field and
gate the SMS on it.

## Test

Unit tests: `npm run test:welcome` (providers are mocked; nothing is sent).

The welcome email (HTML and plain text, including the 6-month variant) ends with the public EstimateAce mailing address from `lib/company-address.ts`:
`EstimateAce, 631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117`.
