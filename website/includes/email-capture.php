<?php
$source = $capture_source ?? 'website';
$success = isset($_GET['subscribed']) && $_GET['subscribed'] === '1';
// Only fixed messages are shown (never text taken from the URL).
$capture_errors = [
  'invalid' => 'Please enter a valid email address.',
  'limit' => 'Too many signups from your connection. Please try again in an hour.',
  'failed' => 'Could not save signup. Email support@estimateace.com and we will add you manually.',
];
$error_code = (string)($_GET['error'] ?? '');
$error = $capture_errors[$error_code] ?? ($error_code !== '' ? $capture_errors['failed'] : '');
?>
<section class="soft">
  <div class="container">
    <div class="cta-band">
      <div>
        <h3>Get the contractor playbook + product updates</h3>
        <p>Practical tips on estimating, scheduling, and getting paid—plus new EstimateAce features. Unsubscribe anytime.</p>
      </div>
      <div>
        <?php if ($success): ?><div class="alert alert-success">You're subscribed. Check your inbox soon.</div><?php endif; ?>
        <?php if ($error): ?><div class="alert alert-error"><?= htmlspecialchars($error) ?></div><?php endif; ?>
        <form class="capture-form" method="post" action="/subscribe.php">
          <input type="hidden" name="source" value="<?= htmlspecialchars($source) ?>" />
          <input type="text" name="name" placeholder="Full name" aria-label="Full name" />
          <input type="email" name="email" placeholder="Work email" required aria-label="Email" />
          <div aria-hidden="true" style="position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden;">
            <label>Leave this field empty <input type="text" name="website" tabindex="-1" autocomplete="off" value="" /></label>
          </div>
          <button class="btn btn-primary" type="submit">Subscribe</button>
        </form>
      </div>
    </div>
  </div>
</section>
