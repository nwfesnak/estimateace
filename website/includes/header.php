<?php
// Each page sets $page_path ('/' or '/pricing') before including this file; it drives the
// canonical URL, the active nav link and the JSON-LD (see includes/seo-head.php).
$page_path = $page_path ?? '/';
$current_page = $page_path === '/' ? 'index' : ltrim($page_path, '/');
$app_url = 'https://app.estimateace.com';
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
<?php include __DIR__ . '/seo-head.php'; ?>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/css/style.css" />
<?php if (!empty($page_css)): ?>
  <link rel="stylesheet" href="<?= htmlspecialchars($page_css) ?>" />
<?php endif; ?>
  <?php include __DIR__ . '/meta-pixel.html'; ?>
</head>
<body>
<div class="announce">Now live — Run your business at <a href="<?= $app_url ?>">app.estimateace.com</a></div>
<header class="site-header">
  <div class="container nav-wrap" id="top-nav">
    <a href="/" class="logo">
      <span class="logo-mark">EA</span>
      <span>EstimateAce</span>
    </a>
    <button class="menu-toggle" type="button" aria-label="Menu" onclick="document.getElementById('top-nav').classList.toggle('nav-open')">☰</button>
    <nav class="nav-links">
      <a href="/" class="<?= $current_page === 'index' ? 'active' : '' ?>">Home</a>
      <a href="/solutions" class="<?= $current_page === 'solutions' ? 'active' : '' ?>">Solutions</a>
      <a href="/receptionist" class="<?= $current_page === 'receptionist' ? 'active' : '' ?>">AI Receptionist</a>
      <a href="/pricing" class="<?= $current_page === 'pricing' ? 'active' : '' ?>">Pricing</a>
      <a href="/resources" class="<?= $current_page === 'resources' ? 'active' : '' ?>">Resources</a>
    </nav>
    <div class="nav-cta">
      <a class="btn btn-outline" href="<?= $app_url ?>">Log In</a>
      <a class="btn btn-primary" href="<?= $app_url ?>">Start Free Trial</a>
    </div>
  </div>
</header>
<main>