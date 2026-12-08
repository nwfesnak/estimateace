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
- **Competitor comparison pages** (for example Jobber, Housecall Pro, Joist, Invoice2go): _not drafted. Copy is coming from Estimate Ace Ads. Put each at `/compare/<name>` or `/<name>-alternative`, and do not name a competitor until the go/no-go is given._
- **Pricing and FAQ page**: staged as an unpublished draft in `_drafts/pricing-faq.php` with open `[NATHAN: ...]` placeholders. It does not replace the live `/pricing` until Nathan fills them in.
- **Articles / blog**: `/blog/...` pages are linked as plain text in the new pages until they exist.

## Held back until Nathan confirms
- `_drafts/` is blocked on the web (403), kept out of the sitemap, and uploaded never. It holds the pricing/FAQ draft and `copy-fixes-nathan-gated.patch` (LiDAR, translation, App Store text and credit-count edits to the live pages). Apply with `git apply website/_drafts/copy-fixes-nathan-gated.patch` once approved.

## Google Search Console (DNS TXT, do not change DNS yet)
1. Search Console, Add property, choose **Domain**, enter `estimateace.com`.
2. Google shows a TXT value: `google-site-verification=<token from Search Console>`.
3. In the DNS zone for `estimateace.com`, add a record: Type `TXT`, Name/Host `@`, Value `google-site-verification=<token>`, TTL default. Keep the existing SPF TXT record. Add this as a separate TXT record.
4. Wait for DNS to propagate, click Verify, then submit `https://estimateace.com/sitemap.xml`.
Alternative with no DNS change: URL-prefix property with the HTML-file method (upload the verification file Google gives you to `public_html`).
