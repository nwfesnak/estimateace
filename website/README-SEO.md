# Marketing site SEO (staged, not uploaded)

Everything here is staged in the repo. Nothing is uploaded to Hostinger and no DNS is changed until Nathan says so.
(`.md` files are blocked from the web by `.htaccess`, so this file is safe to leave on the server.)

## How the pieces fit
| Piece | File |
|---|---|
| Title, meta description, canonical, Open Graph, Twitter card, favicons, manifest, JSON-LD | `includes/seo-head.php` (included by `includes/header.php`) |
| Set per page (PHP): `$page_title`, `$page_description`, `$page_path` (`'/pricing'`), optional `$page_schema` (`['website','software']`), `$page_breadcrumb`, `$page_faqs`, `$page_robots`, `$page_css` | top of each `*.php` page |
| Static `.html` pages (`whats-included`, `6-months-free`, `2-months-free`, `index`, `marketing-landing`) | the SEO block in their `<head>` is the rendered output of `seo-head.php`; if you change `seo-head.php`, re-paste it there |
| Clean URLs, 301s, www and https redirects | `.htaccess` (SEO section) |
| `robots.txt`, `sitemap.xml` | site root. Add each new page to the sitemap when it is published |
| Share image 1200x630, favicon.ico, 32px PNG, apple-touch-icon, 192/512 icons, `site.webmanifest` | `img/og-share.png`, root files |
| Check script (redirect matrix, titles, canonicals, JSON-LD, sitemap) | `scripts/website-seo-check.py` |

## Adding a page
1. Create `my-page.php` (copy `painting-estimate-software.php`): set the `$page_*` variables, then `include __DIR__ . '/includes/header.php';` and `footer.php`.
2. Add the slug to the two clean-URL lists in `.htaccess` (the redirect rule and the internal rewrite rule).
3. Add it to `sitemap.xml` with a `lastmod`.
4. Run `python3 scripts/website-seo-check.py http://127.0.0.1:8080` against a local Apache.

Rules: unique title (about 60 characters max) and description (about 155 max); say "invoices", never the file-format word; no promo counts; no promises about what happens after the trial; no invented prices, ratings, reviews or testimonials; the only public address is the virtual mailbox (`lib/company-address.ts`).

## Content waiting for copy (Estimate Ace Ads)
Placeholders, not written yet. Each becomes a `*.php` page following "Adding a page":
- **More feature pages** (waves 2 and 3): quick-lines, ai-renderings, online-estimate-approval, contractor-scheduling-app, crew-access, recurring-invoices, reports-and-csv, ai-receptionist rewrite.
- **More trade pages**: plumbing, electrical, HVAC, remodeling, flooring, handyman, cleaning, fencing and others.
- **Competitor comparison pages**: built as published pages in `compare/` (Nathan approved naming competitors): `/compare/estimateace-vs-jobber`, `/compare/estimateace-vs-housecall-pro`, `/compare/estimateace-vs-joist`, `/compare/estimateace-vs-invoice2go`. They are in the sitemap. Competitor facts come only from the Ads copy and its Sources list; competitor prices were rechecked Dec 8, 2026 (each page cites its source URL and "checked Dec 8, 2026"; Joist shows both regular and discounted prices; Invoice2go plan prices point to the vendor page). Prices change, so recheck before any later edit.
- **Pricing and FAQ page**: staged as an unpublished draft in `_drafts/pricing-faq.php` (answers filled from the live `pricing.php`; placeholders it could not answer were deleted). It does not replace the live `/pricing`.
- **Articles / blog**: `/blog/...` pages are linked as plain text in the new pages until they exist.

## Held back until Nathan confirms
- `_drafts/` is blocked on the web (403), kept out of the sitemap, and uploaded never. It holds only the pricing/FAQ draft (still noindex).
- **LiDAR stays (Nathan, Dec 8, 2026: "keep lidar we will get that working i will get it tested").** The earlier copy-fixes patch that removed LiDAR was deleted from `_drafts/`. No LiDAR text is removed anywhere. Where LiDAR appears, keep its device note (iPhone 12 Pro or newer Pro, iOS 16+; other devices enter measurements by hand).

## Google Search Console (DNS TXT, do not change DNS yet)
1. Search Console, Add property, choose **Domain**, enter `estimateace.com`.
2. Google shows a TXT value: `google-site-verification=<token from Search Console>`.
3. In the DNS zone for `estimateace.com`, add a record: Type `TXT`, Name/Host `@`, Value `google-site-verification=<token>`, TTL default. Keep the existing SPF TXT record. Add this as a separate TXT record.
4. Wait for DNS to propagate, click Verify, then submit `https://estimateace.com/sitemap.xml`.
Alternative with no DNS change: URL-prefix property with the HTML-file method (upload the verification file Google gives you to `public_html`).

## Decisions, Dec 8, 2026 (6:37 PM ET)
- SMS/email FAQ answer on `/pricing`: "Texts and emails are included with the software." No Twilio, Resend or provider-fee wording anywhere in `website/`.
- `/6-months-free` and `/2-months-free` carry `noindex, follow` and stay out of `sitemap.xml`.
- Organization JSON-LD has `"sameAs": ["https://www.youtube.com/@EstimateAce"]`. The static `.html` pages carry a pasted copy of the head block, so if `includes/seo-head.php` changes, paste the new output into them by hand. Do not rerun the old generator script: it duplicates the block.
- The SoftwareApplication offers ($29.99/month, $249/year) are kept as they are.

## Decisions, Dec 8, 2026 (6:40 PM ET)
- "Leave the promos off the pricing page": `pricing.php` and `_drafts/pricing-faq.php` have no 2-month or 6-month promo wording, no links to the promo landers and no free-promo add-on lines. `scripts/website-seo-check.py` fails if either file mentions them.
- The SMS/email FAQ answer on `pricing.php` now uses the Ads wording (copy-fixes item 40): "Yes. EstimateAce includes the software you need to send estimates, invoices and reminders to your customers by email and text."
- Trial links on the 9 new pages, the 4 comparison pages and the pricing/FAQ draft carry the UTM tags `utm_source=website&utm_medium=organic&utm_campaign=seo&utm_content=<slug>`.
- copy-fixes items that remove "language translation" (10, 15, 22, 23, 31, 38, 39) were NOT applied (Nathan, Dec 8, 6:46 PM ET: "Keep translation on the site everywhere"). Nathan, 6:52 PM ET: "the site allows for multiple languages way more than three", so the three-language list items now say "Translation in many languages" (`pricing.php`, `_drafts/pricing-faq.php`) and "Many languages built in" (home). The home-page language-count stat band stays removed.
