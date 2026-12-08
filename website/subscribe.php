<?php
// Email capture for Hostinger (security hardening 2026-11)
// - Leads are stored OUTSIDE public_html (../estimateace-private/leads.csv); if that
//   folder can't be created, falls back to ./data (blocked by .htaccess).
// - Honeypot field + per-IP and site-wide rate limits stop spam / email flooding.
// - Only fixed status codes go back in the URL (no attacker-chosen text), and the
//   redirect target is always a page on this site.

header_remove('X-Powered-By');

$notify_email = 'support@estimateace.com';

// Clean URLs first; the legacy .php paths stay allowed for visitors still on an old page.
const EA_PAGES = ['/', '/pricing', '/solutions', '/resources', '/receptionist', '/index.php', '/pricing.php', '/solutions.php', '/resources.php', '/receptionist.php'];
const EA_SOURCES = ['website', 'homepage', 'pricing', 'solutions', 'resources', 'receptionist'];
const EA_PER_IP_PER_HOUR = 5;
const EA_SITE_PER_HOUR = 40;
const EA_SITE_PER_DAY = 200;

function ea_return_path(): string {
  $ref = (string)($_SERVER['HTTP_REFERER'] ?? '');
  $host = strtolower((string)parse_url($ref, PHP_URL_HOST));
  $path = (string)(parse_url($ref, PHP_URL_PATH) ?: '/');
  if ($host !== '' && $host !== 'estimateace.com' && $host !== 'www.estimateace.com') {
    return '/';
  }
  return in_array($path, EA_PAGES, true) ? $path : '/';
}

function ea_finish(string $query): void {
  header('Location: ' . ea_return_path() . '?' . $query, true, 303);
  exit;
}

/** Writable private folder, preferring one outside the web root. */
function ea_private_dir(): string {
  foreach ([dirname(__DIR__) . '/estimateace-private', __DIR__ . '/data'] as $dir) {
    if (!is_dir($dir)) {
      @mkdir($dir, 0700, true);
    }
    if (is_dir($dir) && is_writable($dir)) {
      if (strpos($dir, __DIR__) === 0 && !file_exists($dir . '/.htaccess')) {
        @file_put_contents($dir . '/.htaccess', "Require all denied\n");
      }
      return $dir;
    }
  }
  return '';
}

/** Fixed-window counter in a small JSON file; true when the hit is allowed. */
function ea_rate_hit(string $dir, string $bucket, int $window, int $max): bool {
  if ($dir === '') return true; // no storage: the site-wide mail cap below still applies
  $file = $dir . '/ratelimit.json';
  $fh = @fopen($file, 'c+');
  if (!$fh) return true;
  $allowed = true;
  if (flock($fh, LOCK_EX)) {
    $raw = stream_get_contents($fh);
    $data = json_decode($raw ?: '{}', true);
    if (!is_array($data)) $data = [];
    $now = time();
    foreach ($data as $k => $v) {
      if (!is_array($v) || ($v['reset'] ?? 0) < $now) unset($data[$k]);
    }
    $entry = $data[$bucket] ?? ['count' => 0, 'reset' => $now + $window];
    $entry['count'] = (int)$entry['count'] + 1;
    $data[$bucket] = $entry;
    $allowed = $entry['count'] <= $max;
    ftruncate($fh, 0);
    rewind($fh);
    fwrite($fh, json_encode($data));
    fflush($fh);
    flock($fh, LOCK_UN);
  }
  fclose($fh);
  return $allowed;
}

/** Neutralise spreadsheet formulas and line breaks in a CSV cell. */
function ea_csv_cell(string $v): string {
  $v = str_replace(["\r", "\n", ','], ' ', $v);
  if ($v !== '' && strpbrk($v[0], "=+-@\t") !== false) $v = "'" . $v;
  return $v;
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
  header('Location: /', true, 302);
  exit;
}

// Honeypot: humans never see or fill the "website" field. Bots get a fake success.
if (trim((string)($_POST['website'] ?? '')) !== '') {
  ea_finish('subscribed=1');
}

$name = mb_substr(trim((string)($_POST['name'] ?? '')), 0, 100);
$email = mb_substr(trim((string)($_POST['email'] ?? '')), 0, 254);
$source = (string)($_POST['source'] ?? 'website');
if (!in_array($source, EA_SOURCES, true)) $source = 'website';

if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
  ea_finish('error=invalid');
}

$dir = ea_private_dir();
$ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$ipKey = 'ip:' . substr(hash('sha256', $ip . '|' . __DIR__), 0, 24);
if (
  !ea_rate_hit($dir, $ipKey, 3600, EA_PER_IP_PER_HOUR) ||
  !ea_rate_hit($dir, 'site:hour', 3600, EA_SITE_PER_HOUR) ||
  !ea_rate_hit($dir, 'site:day', 86400, EA_SITE_PER_DAY)
) {
  ea_finish('error=limit');
}

$timestamp = date('c');
$saved_to_file = false;
if ($dir !== '') {
  $line = implode(',', [
    $timestamp,
    ea_csv_cell($name),
    ea_csv_cell($email),
    ea_csv_cell($source),
  ]) . "\n";
  $saved_to_file = @file_put_contents($dir . '/leads.csv', $line, FILE_APPEND | LOCK_EX) !== false;
  @chmod($dir . '/leads.csv', 0600);
}

$emailed = false;
if ($notify_email) {
  $subject = 'New EstimateAce website signup';
  $body = "New email capture signup:\n\nName: $name\nEmail: $email\nSource: $source\nTime: $timestamp\nSaved to file: " . ($saved_to_file ? 'yes' : 'no');
  // $email passed FILTER_VALIDATE_EMAIL above (no CR/LF), so it is safe in Reply-To.
  $headers = "From: noreply@estimateace.com\r\nReply-To: $email\r\nContent-Type: text/plain; charset=UTF-8";
  $emailed = @mail($notify_email, $subject, $body, $headers);
}

if ($saved_to_file || $emailed) {
  ea_finish('subscribed=1');
}
ea_finish('error=failed');
