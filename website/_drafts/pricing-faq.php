<?php
// DRAFT (unpublished): kept out of sitemap.xml, noindex, and blocked from the web by .htaccess.
// Every price, plan, trial and FAQ answer below is copied from the live pricing.php (Dec 8, 2026). Placeholders that
// pricing.php could not answer were deleted instead of being invented.
$page_title = 'Pricing and FAQ | EstimateAce';
$page_description = 'Pricing and answers to common questions: $29.99/month or $249/year, with 1,000 EA credits for AI each month. Start a trial.';
$page_path = '/_drafts/pricing-faq';
$page_breadcrumb = 'Pricing and FAQ';
$page_css = '/css/seo-pages.css';
$page_robots = 'noindex,nofollow';
$page_faqs = [
  ['q' => 'Is there a free trial?', 'a' => 'Yes. Start at app.estimateace.com/trial for the standard 14-day trial (not charged until the trial ends · then $29.99/month ($249/year) · cancel anytime). Limited 2-month and 6-month promo offers are also available on their landing pages. Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['q' => 'Does the free promo include add-ons?', 'a' => 'Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['q' => 'Are SMS/email included?', 'a' => 'Texts and emails are included with the software.'],
  ['q' => 'Do I need a card for the trial?', 'a' => 'Yes, for the standard 14-day and 2-month trials. You add a card at signup but aren\'t charged until the trial ends, and you can cancel anytime before then to pay nothing. The 6-month offer needs no card. Limited free trials remain.'],
  ['q' => 'Cancellation & refunds', 'a' => 'Cancel anytime in the app under Profile → Billing → Manage billing. You keep access through the end of the period you paid for. We don\'t give refunds for partial months or years, except where required by law.'],
  ['q' => 'Per-user pricing?', 'a' => 'The main EstimateAce membership includes your account. Additional crew seats are a paid add-on billed in-app at regular price, including during a free trial or promo. Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['q' => 'Payment processing fees?', 'a' => 'Third-party processors charge their own rates. EstimateAce does not take a cut of your transactions.'],
];
include __DIR__ . '/../includes/header.php';
$app_url = 'https://app.estimateace.com';
?>
<div class="draft-banner">DRAFT: not published. Built from the live pricing page.</div>
<section class="page-hero">
  <div class="container">
    <span class="eyebrow">Draft</span>
    <h1>EstimateAce pricing and frequently asked questions</h1>
    <p class="lead">Scan a room with your iPhone. Get a priced estimate from photos. Polished scopes, invoices, and ops — one plan, with 1,000 EA credits for AI each month.</p>
    <div class="hero-actions" style="margin-top:1.25rem;">
      <a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a>
    </div>
  </div>
</section>

<section>
  <div class="container prose">
    <h2>Plans</h2>
    <table><thead><tr><th>Plan</th><th>Price</th><th>Billed</th><th>What it includes</th></tr></thead><tbody>
      <tr><td>Monthly</td><td>$29.99</td><td>Billed monthly after your free trial · Cancel anytime</td><td>Unlimited estimates &amp; invoices; photo estimates: 1–5 photos + a note, priced &amp; editable; AI quotes, job renders, receipt scans, and language translation; LiDAR room scan in the iPhone app on LiDAR-equipped Pro iPhones; AI concept renderings; calendar &amp; client notifications; photo, video &amp; receipt capture; payment provider linking; PWA; 1,000 EA credits for AI each month</td></tr>
      <tr><td>Annual</td><td>$249</td><td>Yearly (save $110.88 vs monthly billing)</td><td>Everything in Monthly; locked annual rate; priority onboarding resources; same 1,000 EA credits for AI each month; appointment reminders included; export &amp; archive included</td></tr>
    </tbody></table>

    <h2>What's included</h2>
    <p><strong>Quote</strong></p>
    <ul><li>Estimates with a running total</li><li>Quick Lines by trade (25 trades)</li><li>AI photo estimates that learn your prices</li><li>Optional add-on lines</li><li>Before-and-after AI renderings</li><li>Job photos, video and receipts</li></ul>
    <p><strong>Win the job</strong></p>
    <ul><li>Client approval from their phone</li><li>Estimate-to-invoice conversion and deposits</li></ul>
    <p><strong>Get paid</strong></p>
    <ul><li>Card payments through Stripe with Apple Pay and Google Pay (bank transfer if enabled)</li><li>PayPal, Venmo, Zelle and check by mail</li><li>Automatic email and text payment reminders every 2, 4 or 6 days, with a per-invoice pause and a Last notification line</li><li>Recurring plans: weekly, monthly or yearly</li></ul>
    <p><strong>Run the business</strong></p>
    <ul><li>Calendar and appointment reminders</li><li>Crew members with per-tab access</li><li>Labor logs and mileage</li><li>Dashboard, reports, CSV export and archives</li><li>Email leads</li></ul>

    <h2>Add-ons</h2>
    <p>The AI Phone Receptionist add-on and credit packs are listed on <a href="/whats-included">what's included</a>. Additional crew seats are a paid add-on billed in-app at regular price, including during a free trial or promo.</p>

    <h2>Free trial</h2>
    <p>Start at app.estimateace.com/trial for the standard 14-day trial (not charged until the trial ends · then $29.99/month ($249/year) · cancel anytime). Limited 2-month and 6-month promo offers are also available on their landing pages. Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.</p>
    <p><a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a></p>

    <h2>Frequently asked questions</h2>
<?php foreach ($page_faqs as $f): ?>
    <h3><?= htmlspecialchars($f['q']) ?></h3>
    <p><?= htmlspecialchars($f['a']) ?><?php if ($f['q'] === 'Cancellation & refunds'): ?> See our <a href="https://app.estimateace.com/terms#cancellation">Terms</a>.<?php endif; ?></p>
<?php endforeach; ?>
    <p><a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a></p>
  </div>
</section>

<?php include __DIR__ . '/../includes/footer.php'; ?>
