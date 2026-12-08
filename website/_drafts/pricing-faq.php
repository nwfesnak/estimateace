<?php
// DRAFT (unpublished): kept out of sitemap.xml, noindex, and blocked from the web by .htaccess. Open [NATHAN: ...] placeholders must be answered before this ships.
$page_title = 'Pricing and FAQ | EstimateAce';
$page_description = 'What\'s included with EstimateAce and answers to common questions from contractors. Start a trial. [NATHAN: confirm final wording]';
$page_path = '/_drafts/pricing-faq';
$page_breadcrumb = 'Pricing and FAQ';
$page_css = '/css/seo-pages.css';
$page_robots = 'noindex,nofollow';
$page_faqs = [
  ['q' => 'How can my customers pay me?', 'a' => 'Customers can pay by card through Stripe, including Apple Pay and Google Pay, and bank transfer is available if you enable it. You can also list PayPal, Venmo, Zelle and check-by-mail details on the payment page.'],
  ['q' => 'Does EstimateAce work for my trade?', 'a' => 'EstimateAce has starter Quick Lines for 25 trades, including painting, roofing, pressure washing, landscaping, plumbing, electrical, HVAC and remodeling. You can edit every line and price.'],
  ['q' => 'Can my crew use it?', 'a' => 'Yes. You can add crew members and choose which tabs each person can see.'],
  ['q' => 'How do payment reminders work?', 'a' => 'Unpaid invoices get automatic email and text reminders every 2, 4 or 6 days. You can pause reminders on any single invoice, and each invoice shows a Last notification line.'],
  ['q' => 'Can I export my records?', 'a' => 'Yes. Reports show paid work and open invoices, you can export a CSV, and completed work can be archived.'],
  ['q' => 'Do I need to be at a computer?', 'a' => 'No. EstimateAce works in your phone\'s browser at app.estimateace.com.'],
];
include __DIR__ . '/../includes/header.php';
$app_url = 'https://app.estimateace.com';
?>
<div class="draft-banner">DRAFT: not published. Open [NATHAN: ...] items need answers before this page ships.</div>
<section class="page-hero">
  <div class="container">
    <span class="eyebrow">Draft</span>
    <h1>EstimateAce pricing and frequently asked questions</h1>
    <p class="lead">Everything you need to quote, invoice and get paid, in one app. Try it first, then decide.</p>
    <div class="hero-actions" style="margin-top:1.25rem;">
      <a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a>
    </div>
  </div>
</section>

<section>
  <div class="container prose">
    <p><em><strong>Placeholders:</strong> every `[NATHAN: ...]` below needs an answer from Nathan before this page goes live. No prices, trial terms or post-trial promises are drafted here. The existing `/pricing.php` page currently publishes prices; see `../README.md`.</em></p>
    <h2>Plans</h2>
    <table><thead><tr><th>Plan</th><th>Price</th><th>Billed</th><th>What it includes</th></tr></thead><tbody><tr><td>[NATHAN: plan name]</td><td>[NATHAN: price]</td><td>[NATHAN: billing period]</td><td>[NATHAN: list; see "What's included" below]</td></tr><tr><td>[NATHAN: plan name, if there is a second plan]</td><td>[NATHAN: price]</td><td>[NATHAN: billing period]</td><td>[NATHAN: list]</td></tr></tbody></table>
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
    <p>[NATHAN: list any add-ons (for example the AI Receptionist: answers calls, saves leads, transfers), with names, what they include and how they are billed. Leave this section out if you prefer to explain add-ons only in the app.]</p>
    <h2>Free trial</h2>
    <p>[NATHAN: trial length, whether a card is needed, and any limits. Write only what you want to stand behind. This page does not make promises about what happens when the trial ends.]</p>
    <p><a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a></p>
    <h2>Frequently asked questions</h2>
    <h3>How does the free trial work?</h3>
    <p>[NATHAN: answer]</p>
    <h3>Do I need a card to start?</h3>
    <p>[NATHAN: answer]</p>
    <h3>How do I cancel?</h3>
    <p>[NATHAN: answer]</p>
    <h3>What happens when the trial ends?</h3>
    <p>[NATHAN: answer, or remove this question. Marketing will not draft this one.]</p>
    <h3>How can my customers pay me?</h3>
    <p>Customers can pay by card through Stripe, including Apple Pay and Google Pay, and bank transfer is available if you enable it. You can also list PayPal, Venmo, Zelle and check-by-mail details on the payment page.</p>
    <h3>Does EstimateAce work for my trade?</h3>
    <p>EstimateAce has starter Quick Lines for 25 trades, including painting, roofing, pressure washing, landscaping, plumbing, electrical, HVAC and remodeling. You can edit every line and price.</p>
    <h3>Can my crew use it?</h3>
    <p>Yes. You can add crew members and choose which tabs each person can see.</p>
    <h3>How do payment reminders work?</h3>
    <p>Unpaid invoices get automatic email and text reminders every 2, 4 or 6 days. You can pause reminders on any single invoice, and each invoice shows a Last notification line.</p>
    <h3>Can I export my records?</h3>
    <p>Yes. Reports show paid work and open invoices, you can export a CSV, and completed work can be archived.</p>
    <h3>What does the AI Receptionist do?</h3>
    <p>It answers calls, saves leads and can transfer calls. [NATHAN: how it is offered and billed]</p>
    <h3>Do I need to be at a computer?</h3>
    <p>No. EstimateAce works in your phone's browser at app.estimateace.com.</p>
    <h3>How do I get help?</h3>
    <p>[NATHAN: support email, phone or chat details to publish.] Short tutorial videos cover setup, estimates, invoices, payments and more.</p>
    <p><a class="btn btn-primary btn-lg" href="https://app.estimateace.com/trial">Start your trial</a></p>
  </div>
</section>

<?php include __DIR__ . '/../includes/footer.php'; ?>
