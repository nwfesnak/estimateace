/**
 * Daily admin digest for accounts that newly crossed 30 days inactive.
 *
 * Replaces the old inactive-trial cleanup (warning email → data export →
 * account deletion). Inactivity must never delete user data. This module only
 * builds a report email for the operators.
 *
 * Last activity is the same signal the previous job used: the latest of
 * auth.users.created_at, last_sign_in_at, and auth.sessions updated_at /
 * refreshed_at.
 */
export const INACTIVITY_DIGEST_POLICY = {
  afterDays: 30,
  recipients: ['admin@estimateace.com', 'nwfesnak@gmail.com'] as const,
  from: 'EstimateAce <admin@estimateace.com>',
  replyTo: 'admin@estimateace.com',
} as const;

const DAY = 24 * 60 * 60 * 1000;

export type DigestCandidate = {
  user_id: string;
  email: string | null;
  full_name?: string | null;
  company?: string | null;
  last_active_at: string;
};

export type DigestReportRow = {
  user_id: string;
  last_active_at: string;
  reported_at?: string | null;
};

function ms(v: string | null | undefined): number {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

function sameInstant(a: string, b: string): boolean {
  const x = ms(a);
  const y = ms(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

export function inactiveDays(lastActiveAt: string, now: Date): number {
  const last = ms(lastActiveAt);
  if (!Number.isFinite(last)) return 0;
  return Math.floor((now.getTime() - last) / DAY);
}

/** Accounts that have just crossed the threshold and have not been reported for this inactivity streak. */
export function selectNewDigestAccounts(
  candidates: DigestCandidate[],
  alreadyReported: DigestReportRow[],
  now: Date,
  afterDays = INACTIVITY_DIGEST_POLICY.afterDays
): DigestCandidate[] {
  return candidates.filter((c) => {
    if (!c.user_id || !Number.isFinite(ms(c.last_active_at))) return false;
    if (inactiveDays(c.last_active_at, now) < afterDays) return false;
    const already = alreadyReported.some(
      (r) => r.user_id === c.user_id && sameInstant(r.last_active_at, c.last_active_at)
    );
    return !already;
  });
}

export function formatDigestDate(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (!Number.isFinite(d.getTime())) return 'unknown';
  const date = d.toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const time = d.toLocaleTimeString('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${date}, ${time} ET`;
}

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function displayName(c: DigestCandidate): string {
  const n = String(c.full_name || '').trim();
  return n || '—';
}

function displayCompany(c: DigestCandidate): string {
  const n = String(c.company || '').trim();
  return n || '—';
}

function displayEmail(c: DigestCandidate): string {
  const n = String(c.email || '').trim();
  return n || '—';
}

export function buildInactivityDigestEmail(
  accounts: DigestCandidate[],
  now: Date
): { subject: string; text: string; html: string } {
  const n = accounts.length;
  const subject =
    n === 1
      ? 'EstimateAce: 1 account newly inactive for over 30 days'
      : `EstimateAce: ${n} accounts newly inactive for over 30 days`;
  const generated = formatDigestDate(now);
  const lines = accounts.map((c, i) => {
    const days = inactiveDays(c.last_active_at, now);
    return `${i + 1}. ${displayName(c)} | ${displayCompany(c)} | ${displayEmail(c)} | last active ${formatDigestDate(c.last_active_at)} (${days} days)`;
  });
  const text = [
    `These EstimateAce accounts newly crossed 30 days without activity as of ${generated}.`,
    '',
    'No accounts were deleted. This is a notification only.',
    '',
    ...lines,
    '',
    '— EstimateAce',
  ].join('\n');

  const rows = accounts
    .map((c) => {
      const days = inactiveDays(c.last_active_at, now);
      return `<tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0">${esc(displayName(c))}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0">${esc(displayCompany(c))}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0">${esc(displayEmail(c))}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0">${esc(formatDigestDate(c.last_active_at))}<br><span style="color:#64748b;font-size:12px">${days} days inactive</span></td>
      </tr>`;
    })
    .join('');

  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f4;padding:24px 12px">
<div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;line-height:1.55">
  <div style="background:#059669;color:#ffffff;padding:18px 24px;font-weight:800;font-size:20px;letter-spacing:-0.01em">EstimateAce</div>
  <div style="padding:24px">
    <p style="margin:0 0 8px;font-size:18px;font-weight:700">Accounts newly inactive for over 30 days</p>
    <p style="margin:0 0 16px;color:#475569;font-size:14px">As of ${esc(generated)}. No accounts were deleted. This is a notification only.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <thead>
        <tr style="background:#f8fafc;text-align:left">
          <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0">Name</th>
          <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0">Company</th>
          <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0">Email</th>
          <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0">Last active</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <div style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:12px;border-top:1px solid #e2e8f0">
    EstimateAce · Internal inactivity digest
  </div>
</div></body></html>`;

  return { subject, text, html };
}
