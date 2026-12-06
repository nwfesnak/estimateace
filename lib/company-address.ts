/**
 * Public EstimateAce business mailing address (virtual mailbox).
 * Use this everywhere a company postal address is needed: email footers, legal
 * pages, and the marketing site. Never use a home address.
 */
export const COMPANY_NAME = 'EstimateAce';

export const COMPANY_POSTAL_ADDRESS =
  '631 Brawley School Rd, Ste 300 #1178, Mooresville, NC 28117';

/** Name on one line, street address on the next, for letters and email footers. */
export const COMPANY_POSTAL_BLOCK = `${COMPANY_NAME}\n${COMPANY_POSTAL_ADDRESS}`;

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Small HTML footer block for EstimateAce marketing and system emails. */
export function companyPostalAddressHtml(
  style = 'font-size:12px;color:#94a3b8;margin:12px 0 0;line-height:1.5'
): string {
  return `<p style="${style}">${escapeHtml(COMPANY_NAME)}<br>${escapeHtml(COMPANY_POSTAL_ADDRESS)}</p>`;
}
