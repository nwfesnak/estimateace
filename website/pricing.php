<?php
$page_title = 'Pricing | EstimateAce — AI Estimates from $29.99/mo';
$page_description = 'Photo estimates, LiDAR room scan on Pro iPhones, and AI concept renderings — plus unlimited estimates, invoices, scheduling, and payments. $29.99/month or $249/year. 14-day free trial.';
include __DIR__ . '/includes/header.php';
$app_url = 'https://app.estimateace.com';
$monthly = 29.99;
$annual = 249;
$savings = round($monthly * 12 - $annual, 2);
?>

<section class="page-hero">
  <div class="container">
    <span class="eyebrow">Pricing</span>
    <h1>AI estimating at a tool price</h1>
    <p class="lead">Scan a room with your iPhone. Get a priced estimate from photos. Polished scopes, invoices, and ops — one plan, with 1,000 EA credits for AI each month.</p>
    <p style="margin:1rem 0 0;"><a href="/whats-included.html">See what's included</a> — 1,000 EA credits for AI each month (AI quotes, photo estimates, job renders, receipt scans, translation), LiDAR room scan, the AI Phone Receptionist add-on, and credit packs.</p>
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
          <li>English, Spanish & French</li>
          <li>1,000 EA credits for AI each month — <a href="/whats-included.html">see what's included</a></li>
        </ul>
        <a class="btn btn-outline btn-lg" href="<?= $app_url ?>/trial?plan=monthly" style="width:100%;">Start Monthly</a>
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
          <li>Same 1,000 EA credits for AI each month — <a href="/whats-included.html">see what's included</a></li>
          <li>Appointment reminders included</li>
          <li>Export & archive included</li>
        </ul>
        <a class="btn btn-primary btn-lg" href="<?= $app_url ?>/trial?plan=yearly" style="width:100%;">Start Annual</a>
      </article>
    </div>
  </div>
</section>

<section class="soft">
  <div class="container cards-2">
    <article class="card"><h3>Does LiDAR room scan work on every phone?</h3><p>Room scan is in the EstimateAce iPhone app on LiDAR-equipped Pro iPhones (iPhone 12 Pro or newer Pro models, iOS 16+). The App Store listing is coming soon and is not published yet. On other devices you enter length, width, and height yourself. Measurements are a starting point for your estimate and are not guaranteed exact.</p></article>
    <article class="card"><h3>Is there a free trial?</h3><p>Yes. Start at app.estimateace.com/trial for the standard 14-day trial (not charged until the trial ends · then $29.99/month ($249/year) · cancel anytime). Limited 2-month and 6-month promo offers are also available on their landing pages. Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.</p></article>
    <article class="card"><h3>Does the free promo include add-ons?</h3><p>Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.</p></article>

    <article class="card"><h3>Are SMS/email included?</h3><p>The software is included. Twilio and Resend usage fees are billed by those providers separately.</p></article>
    <article class="card"><h3>Do I need a card for the trial?</h3><p>Yes, for the standard 14-day and 2-month trials. You add a card at signup but aren't charged until the trial ends, and you can cancel anytime before then to pay nothing. The 6-month offer needs no card. Limited free trials remain.</p></article>
    <article class="card"><h3>Cancellation &amp; refunds</h3><p>Cancel anytime in the app under Profile → Billing → Manage billing. You keep access through the end of the period you paid for. We don't give refunds for partial months or years, except where required by law. See our <a href="https://app.estimateace.com/terms#cancellation">Terms</a>.</p></article>
    <article class="card"><h3>Per-user pricing?</h3><p>The main EstimateAce membership includes your account. Additional crew seats are a paid add-on billed in-app at regular price, including during a free trial or promo. Free promo covers the EstimateAce membership only. AI Receptionist and additional crew seats are billed separately at regular price.</p></article>
    <article class="card"><h3>Payment processing fees?</h3><p>Third-party processors charge their own rates. EstimateAce does not take a cut of your transactions.</p></article>
  </div>
</section>

<?php $capture_source = 'pricing'; include __DIR__ . '/includes/email-capture.php'; ?>
<?php include __DIR__ . '/includes/footer.php'; ?>