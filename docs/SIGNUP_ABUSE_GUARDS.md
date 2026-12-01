# Signup anti-abuse guards (Dec 2026)

Nathan approved building these on 2026-12-01 at 5:03 PM ET: "build the 4 recommended spam fixes plus the 7-day 100 credit limit and block repeat trials after delete, as a PR, don't merge yet".

| # | Guard | Where | Works after deploy without live changes? |
|---|-------|-------|------------------------------------------|
| 1 | Disposable email domains blocked at signup | `lib/signup-guard.ts` + vendored `lib/disposable-email-domains.ts` (10,520 domains, CC0 list); `/api/auth/signup-check` (friendly error on `/trial`); Supabase hook (hard block); disposable emails never get a free trial (start-trial / status / checkout) | Yes for the form message and "no free trial". The hard block needs the hook (below) |
| 2 | Max 5 signups per IP per hour | `/api/auth/signup-check` (form) and `/api/auth/hooks/before-user-created` (hard block). IP stored only as a salted sha256 in the `rate_limit_counters` bucket name (auto-cleaned after 3 days) | Form check: yes. Hard block: needs the hook, or the Vercel Firewall rule below |
| 3 | No welcome SMS for 6-month promo signups | `lib/welcome-onboarding.ts` (email still sent; standard / 2-month still get the text) | Yes |
| 4 | Email Nathan once when 15 of 20 promo spots are claimed | `lib/promo-alerts.ts`, called after a new spot claim in `/api/billing/start-trial` and `/api/billing/status`. Recipients: existing owner-alert addresses (`PLATFORM_OWNER_ALERT_EMAIL` / `ADMIN_EMAIL`, else built-in defaults). Threshold override: `PROMO_ALERT_THRESHOLD` | Needs the migration (marker table). Without it, nothing is sent |
| 5 | First 7 days of a trial: 100 AI credits, then 400 | `lib/ai-allowance.ts` (`AI_TRIAL_RAMP`), passed to the existing `ai_usage_reserve` RPC as `p_included`; app shows a note | Yes |
| 6 | Email / phone that already had a free trial gets no new trial, even after deleting the account | `lib/trial-history.ts`; recorded at promo claim, card-trial checkout (webhook), and in the account purge before data is deleted; checked in start-trial / status / checkout | Needs the migration. Without it the check fails open (trials work as before) |

## Needs Nathan's separate approval (nothing here has been applied)

### A. Database migration: `supabase/signup-abuse-guards-2026-12.sql`

Adds `trial_identity_history` (hashes only) and `promo_threshold_alerts`, three helper functions, and backfills accounts that already had a trial. Service role only. Safe to re-run. Rollback SQL is in the file header. Tested on a scratch Postgres 17 (applied twice and idempotent; anon / authenticated denied).

Order: merge + deploy the app first, then run the SQL (the app fails open until then).

### B. Supabase "Before User Created" hook (hard server-side block for #1 and #2)

The `/trial` form calls Supabase directly, so only Supabase can hard-stop a scripted signup.

1. Supabase dashboard → Authentication → Hooks → **Before User Created** → type HTTPS → URL `https://app.estimateace.com/api/auth/hooks/before-user-created` → generate the secret.
2. Vercel env (Production): `SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET` = that secret (`v1,whsec_...`), redeploy.
3. Then enable the hook. If the secret is missing, the route allows every signup, so signups never break.

Crew logins created by the app (`app_metadata.is_crew`) are always allowed.

### C. Equivalent Vercel Firewall rule (optional; if Nathan prefers the edge)

It only sees requests to app.estimateace.com, so it rate-limits the form's pre-check, not Supabase itself. Rule:

- Name: `Signup check: 5 per IP per hour`
- If: Request Path equals `/api/auth/signup-check` AND Method equals `POST`
- Then: Rate Limit, Fixed Window, 3600 s, 5 requests, key: IP address, action: Deny (429)

Supabase's own Auth rate limit (Authentication → Rate Limits → "sign-ups and sign-ins", per IP) is the other edge option. Changing it is a live setting too.

### D. Optional env vars (defaults are fine)

- `SIGNUP_IP_LIMIT_PER_HOUR` (default 5)
- `PROMO_ALERT_THRESHOLD` (default 15)
- `SUPABASE_BEFORE_USER_CREATED_HOOK_SECRET` (only with B)

## Notes

- Normalization: email lowercased, `+tag` removed, Gmail dots removed (`googlemail.com` becomes `gmail.com`). Phone in E.164. `sha256('ea-trial:v1:<kind>:<value>')`. TS and SQL are checked against the same vectors in `scripts/test-signup-guard.test.mjs`.
- A blocked user still gets an account. The 6-month form says a free trial was already used. Card offers go to Checkout with no trial period, and the in-app paywall says why.
- Trial ramp day 0 is the `subscriptions` row creation (signup or first login), the same anchor as the AI credit periods.
