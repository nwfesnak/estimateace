<?php
/**
 * Shared SEO tags for the marketing site: description, title, canonical, Open Graph,
 * Twitter card, favicons, web manifest and JSON-LD. Included from includes/header.php.
 *
 * Inputs (set by the page before including header.php):
 *   $page_title        string  required, keep to about 60 characters
 *   $page_description  string  required, keep to about 155 characters
 *   $page_path         string  clean path, e.g. '/pricing' ('/' for the home page)
 *   $page_schema       array   optional extra JSON-LD blocks: 'website', 'software'
 *   $page_faqs         array   optional [['q' => '...', 'a' => '...'], ...]. Only pass FAQs that
 *                              are also shown visibly on the page (FAQPage requirement).
 *   $page_image        string  optional absolute share-image URL (default /img/og-share.png)
 *   $page_breadcrumb   string  optional label: adds a Home > label BreadcrumbList
 *   $page_robots       string  optional robots meta, e.g. 'noindex,nofollow' (drafts)
 *
 * Static .html pages cannot include PHP: paste the rendered output of this file into their
 * <head> (see website/README-SEO.md).
 */
$ea_site  = 'https://estimateace.com';
$seo_path = $page_path ?? '/';
$seo_url  = $ea_site . $seo_path;
$seo_img  = $page_image ?? ($ea_site . '/img/og-share.png');
$seo_t    = $page_title ?? 'EstimateAce | Field Service Management for Contractors';
$seo_d    = $page_description ?? 'EstimateAce is field service software for contractors: estimates, AI pricing, scheduling, invoicing, and client notifications in one platform.';
$e = static fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$ld = static fn(array $d) => '<script type="application/ld+json">' . json_encode($d, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP) . '</script>';

// Organization: the virtual mailbox is the only public address. sameAs: the YouTube channel Nathan approved.
$org = [
  '@context' => 'https://schema.org',
  '@type' => 'Organization',
  '@id' => $ea_site . '/#organization',
  'name' => 'EstimateAce',
  'url' => $ea_site . '/',
  'logo' => ['@type' => 'ImageObject', 'url' => $ea_site . '/icon-512.png', 'width' => 512, 'height' => 512],
  'sameAs' => ['https://www.youtube.com/@EstimateAce'],
  'address' => [
    '@type' => 'PostalAddress',
    'streetAddress' => '631 Brawley School Rd, Ste 300 #1178',
    'addressLocality' => 'Mooresville',
    'addressRegion' => 'NC',
    'postalCode' => '28117',
    'addressCountry' => 'US',
  ],
  'contactPoint' => ['@type' => 'ContactPoint', 'contactType' => 'customer support', 'email' => 'admin@estimateace.com'],
];
$blocks = [$org];
$schema = $page_schema ?? [];
if (in_array('website', $schema, true)) {
  $blocks[] = [
    '@context' => 'https://schema.org',
    '@type' => 'WebSite',
    '@id' => $ea_site . '/#website',
    'name' => 'EstimateAce',
    'url' => $ea_site . '/',
    'publisher' => ['@id' => $ea_site . '/#organization'],
  ];
}
if (in_array('software', $schema, true)) {
  // Prices are the ones shown on /pricing. No ratings or reviews.
  $blocks[] = [
    '@context' => 'https://schema.org',
    '@type' => 'SoftwareApplication',
    '@id' => $ea_site . '/#software',
    'name' => 'EstimateAce',
    'url' => $ea_site . '/',
    'applicationCategory' => 'BusinessApplication',
    'operatingSystem' => 'Web',
    'description' => 'Estimating and invoicing app for contractors: estimates with Quick Lines, AI photo estimates, client approval from a phone, invoices, deposits, payments, reminders, calendar and crew access.',
    'publisher' => ['@id' => $ea_site . '/#organization'],
    'offers' => [
      ['@type' => 'Offer', 'name' => 'Monthly', 'price' => '29.99', 'priceCurrency' => 'USD', 'url' => $ea_site . '/pricing'],
      ['@type' => 'Offer', 'name' => 'Yearly', 'price' => '249', 'priceCurrency' => 'USD', 'url' => $ea_site . '/pricing'],
    ],
  ];
}
if (!empty($page_breadcrumb) && $seo_path !== '/') {
  $blocks[] = [
    '@context' => 'https://schema.org',
    '@type' => 'BreadcrumbList',
    'itemListElement' => [
      ['@type' => 'ListItem', 'position' => 1, 'name' => 'Home', 'item' => $ea_site . '/'],
      ['@type' => 'ListItem', 'position' => 2, 'name' => $page_breadcrumb, 'item' => $seo_url],
    ],
  ];
}
if (!empty($page_faqs)) {
  $blocks[] = [
    '@context' => 'https://schema.org',
    '@type' => 'FAQPage',
    'mainEntity' => array_map(static fn($f) => [
      '@type' => 'Question',
      'name' => $f['q'],
      'acceptedAnswer' => ['@type' => 'Answer', 'text' => $f['a']],
    ], $page_faqs),
  ];
}
?>
  <meta name="description" content="<?= $e($seo_d) ?>" />
  <title><?= $e($seo_t) ?></title>
  <link rel="canonical" href="<?= $e($seo_url) ?>" />
<?php if (!empty($page_robots)): ?>
  <meta name="robots" content="<?= $e($page_robots) ?>" />
<?php endif; ?>
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="EstimateAce" />
  <meta property="og:title" content="<?= $e($seo_t) ?>" />
  <meta property="og:description" content="<?= $e($seo_d) ?>" />
  <meta property="og:url" content="<?= $e($seo_url) ?>" />
  <meta property="og:image" content="<?= $e($seo_img) ?>" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="EstimateAce: quote from the truck, run the job in one app" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="<?= $e($seo_t) ?>" />
  <meta name="twitter:description" content="<?= $e($seo_d) ?>" />
  <meta name="twitter:image" content="<?= $e($seo_img) ?>" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="manifest" href="/site.webmanifest" />
  <meta name="theme-color" content="#0d9488" />
<?php foreach ($blocks as $b): ?>
  <?= $ld($b) ?>

<?php endforeach; ?>
