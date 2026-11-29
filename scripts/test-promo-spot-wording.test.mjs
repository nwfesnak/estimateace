// Run: node --test scripts/test-promo-spot-wording.test.mjs
// Public 6-month promo pages must not show remaining/limit counts.
// The 20-spot cap itself stays enforced server-side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(root, p), 'utf8');

const COUNT_PATTERNS = [
  /spots left/i,
  /of 20 spots/i,
  /first 20 signups/i,
  /limited to the first \$\{/,
  /All \$\{[^}]*\} spots are taken/,
  /All \{spots\?\.limit/,
  /\{spots\.remaining\} of \{spots\.limit\}/,
];

test('trial page replaces public spot counts with "Limited free trials remain"', () => {
  const trial = src('app/trial/page.tsx');
  assert.match(trial, /Limited free trials remain/);
  for (const re of COUNT_PATTERNS) {
    assert.doesNotMatch(trial, re, `trial page should not contain ${re}`);
  }
  // Sold-out UI stays, without a numeric cap.
  assert.match(trial, /This \{trialLabel\} offer is full/);
  assert.match(trial, /Start the standard free trial/);
  // Still consults the public status API for the open/closed flag only.
  assert.match(trial, /\/api\/billing\/promo-spots\?promo=\$\{offer\}/);
  assert.match(trial, /latest\.open === false/);
  assert.match(trial, /setSpots\(\{ open: d\.open \}\)/);
});

test('start-trial sold-out error has no numeric cap, but still claims a spot', () => {
  const route = src('app/api/billing/start-trial/route.ts');
  assert.match(route, /const claim = await claimPromoSpot\(admin, freeOffer, user\.id\);/);
  assert.match(route, /if \(!claim\.ok\)/);
  assert.match(route, /This \$\{label\} offer is full\. You can still start the standard free trial\./);
  assert.doesNotMatch(route, /All \$\{claim\.limit\} spots are taken/);
  assert.doesNotMatch(route, /first 20/);
  // JSON may still include limit/remaining for callers; enforcement uses claim.ok.
  assert.match(route, /full: !claim\.error,/);
  assert.match(route, /limit: claim\.limit,/);
  assert.match(route, /remaining: 0,/);
});

test('cap enforcement modules are unchanged in this wording change', () => {
  const promo = src('lib/promo-spots.ts');
  const api = src('app/api/billing/promo-spots/route.ts');
  const sql = src('supabase/trial-offers-2026-11.sql');
  assert.match(promo, /export async function getPromoSpotStatus/);
  assert.match(promo, /export async function claimPromoSpot/);
  assert.match(promo, /open: remaining > 0/);
  assert.match(api, /getPromoSpotStatus\(admin, promo\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.claim_promo_spot/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.promo_spot_status/);
});
