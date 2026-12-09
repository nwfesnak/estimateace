<?php
// DRAFT (unpublished): kept out of sitemap.xml, noindex, and blocked from the web by .htaccess.
// Built from the Estimate Ace Ads batch 1 copy pages/pricing-faq.md, which is based on the live pricing.php.
// Unpublished draft. The promotional offers are left off the pricing page (Nathan). LiDAR stays.
$page_title = 'Pricing and FAQ | EstimateAce';
$page_description = 'EstimateAce plans, what\'s included, the free trial, add-ons, and answers to common contractor questions.';
$page_path = '/_drafts/pricing-faq';
$page_breadcrumb = 'Pricing and FAQ';
$page_robots = 'noindex,nofollow';
$app_url = 'https://app.estimateace.com';
$monthly = 29.99;
$annual = 249;
$savings = round($monthly * 12 - $annual, 2);
$utm = 'utm_source=website&amp;utm_medium=organic&amp;utm_campaign=seo&amp;utm_content=pricing-faq';
$faqs = [
  ['Does LiDAR room scan work on every phone?', 'Room scan is in the EstimateAce iPhone app on LiDAR-equipped Pro iPhones (iPhone 12 Pro or newer Pro models, iOS 16+). The App Store listing is coming soon and is not published yet. On other devices you enter length, width, and height yourself. Measurements are a starting point for your estimate and are not guaranteed exact.'],
  ['Is there a free trial?', 'Yes. Start at app.estimateace.com/trial for the standard 14-day trial (not charged until the trial ends · then $29.99/month ($249/year) · cancel anytime). AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['Are add-ons included?', 'The plan covers the EstimateAce membership. AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['Are SMS/email included?', 'Yes. EstimateAce includes the software you need to send estimates, invoices and reminders to your customers by email and text.'],
  ['Do I need a card for the trial?', 'Yes, for the standard 14-day trial. You add a card at signup but aren\'t charged until the trial ends, and you can cancel anytime before then to pay nothing. Limited free trials remain.'],
  ['Cancellation &amp; refunds', 'Cancel anytime in the app under Profile → Billing → Manage billing. You keep access through the end of the period you paid for. We don\'t give refunds for partial months or years, except where required by law. See our <a href="https://app.estimateace.com/terms#cancellation">Terms</a>.'],
  ['Per-user pricing?', 'The main EstimateAce membership includes your account. Additional crew seats are a paid add-on billed in-app at regular price, including during a free trial. AI Receptionist and additional crew seats are billed separately at regular price.'],
  ['Payment processing fees?', 'Third-party processors charge their own rates. EstimateAce does not take a cut of your transactions.'],
  ['How much does EstimateAce cost?', '$29.99 per month or $249 per year.'],
  ['How do I cancel?', 'Cancel anytime in the app under Profile → Billing → Manage billing. You keep access through the end of the period you paid for.'],
  ['Does EstimateAce take a cut of my payments?', 'EstimateAce does not take a cut of your transactions. Third-party processors charge their own rates.'],
];
$page_faqs = array_map(static fn($f) => ['q' => html_entity_decode($f[0], ENT_QUOTES), 'a' => trim(html_entity_decode(strip_tags($f[1]), ENT_QUOTES))], $faqs);
?>
<?php include __DIR__ . '/../includes/header.php';
?>
<div class="draft-banner">DRAFT: not published.</div>

<section class="page-hero">
  <div class="container">
    <span class="eyebrow">Pricing</span>
    <h1>AI estimating at a tool price</h1>
    <p class="lead">Scan a room with your iPhone. Get a priced estimate from photos. Polished scopes, invoices, and ops — one plan, with 1,000 EA credits for AI each month.</p>
    <p style="margin:1rem 0 0;"><a href="/whats-included">See what's included</a> — 1,000 EA credits for AI each month (AI quotes, photo estimates, job renders, receipt scans, translation), LiDAR room scan, the AI Phone Receptionist add-on, and credit packs.</p>
  </div>
</section>

<section>
  <div class="container">
    <div class="pricing-grid">
      <article class="price-card">
        <h3>Monthly</h3>
        <div class="price">$<?= number_format($monthly, 2) ?> <small>/ month</small></div>
        <p class="price-note">Billed monthly after your free trial · Cancel anytime</p>
        <ul class="feature-list" style="margin-bottom:1.5rem;">
          <li>Unlimited estimates & invoices</li>
          <li>Photo estimates: 1–5 photos + a note, priced &amp; editable</li>
          <li>AI quotes, job renders, receipt scans, and language translation</li>
          <li>LiDAR room scan in the iPhone app on LiDAR-equipped Pro iPhones (iPhone 12 Pro or newer Pro models, iOS 16+). Other devices enter measurements by hand</li>
          <li>AI concept renderings (job renders), labelled for customers</li>
          <li>Calendar & client notifications</li>
          <li>Photo, video & receipt capture</li>
          <li>Payment provider linking</li>
          <li>PWA — install on home screen</li>
          <li>Translates into every language</li>
          <li>1,000 EA credits for AI each month — <a href="/whats-included">see what's included</a></li>
        </ul>
        <a class="btn btn-outline btn-lg" href="<?= $app_url ?>/trial?plan=monthly&amp;<?= $utm ?>" style="width:100%;">Start Monthly</a>
      </article>
      <article class="price-card featured">
        <span class="badge">Best value</span>
        <h3>Annual</h3>
        <div class="price">$<?= number_format($annual, 0) ?> <small>/ year</small></div>
        <p class="price-note">Save $<?= number_format($savings, 2) ?> vs monthly billing</p>
        <ul class="feature-list" style="margin-bottom:1.5rem;">
          <li>Everything in Monthly</li>
          <li>Locked annual rate</li>
          <li>Best for established crews</li>
          <li>Priority onboarding resources</li>
          <li>Same 1,000 EA credits for AI each month — <a href="/whats-included">see what's included</a></li>
          <li>Appointment reminders included</li>
          <li>Export & archive included</li>
        </ul>
        <a class="btn btn-primary btn-lg" href="<?= $app_url ?>/trial?plan=yearly&amp;<?= $utm ?>" style="width:100%;">Start Annual</a>
      </article>
    </div>
  </div>
</section>

<section class="soft">
  <div class="container cards-2">
<?php foreach ($faqs as $f): ?>
    <article class="card"><h3><?= $f[0] ?></h3><p><?= $f[1] ?></p></article>
<?php endforeach; ?>
  </div>
</section>

<section>
  <div class="container prose">
    <h2>Add-ons (from the live "What's included" page, for reference)</h2>
    <ul>
      <li><strong>AI Phone Receptionist — $49.99/month.</strong> "Billed separately from your EstimateAce membership — including during a free trial." The add-on "includes 100 minutes/month (30/day max)".</li>
      <li><strong>Crew member — $14.99/month per crew member.</strong> "Month-to-month, billed separately from your EstimateAce membership — including during a free trial."</li>
    </ul>
    <p><a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial?<?= $utm ?>">Start your trial</a></p>
  </div>
</section>

<?php $capture_source = 'pricing'; include __DIR__ . '/../includes/email-capture.php'; ?>
<?php include __DIR__ . '/../includes/footer.php'; ?>