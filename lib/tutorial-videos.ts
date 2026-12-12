/**
 * Built-in EstimateAce help videos shown in the Profile tab's Videos section.
 *
 * Append a new entry here (title + url) to add a video. Leave out any video
 * that does not have a public URL yet.
 */
export type TutorialVideo = {
  title: string;
  url: string;
  description?: string;
};

export const TUTORIAL_VIDEOS: TutorialVideo[] = [
  {
    title: 'EstimateAce Dashboard Tour in 45 Seconds',
    url: 'https://youtube.com/shorts/XVE3O8CMKPw',
    description: 'Leads, active estimates, unpaid invoices, and year-to-date sales at a glance.',
  },
  {
    title: 'EstimateAce Estimates Tab: Search & Manage Quotes',
    url: 'https://youtube.com/shorts/-TZKQlvcYn8',
    description: 'Search, open, approve, and archive active quotes.',
  },
  {
    title: "EstimateAce Invoices Tab: Collect What's Due",
    url: 'https://youtube.com/shorts/7OWgOuCD6kI',
    description: 'Send, collect, or convert open invoices back to an estimate.',
  },
  {
    title: 'Start a New Estimate in EstimateAce',
    url: 'https://youtube.com/shorts/a6Sij1lE-gc',
    description: 'Customer details, line items, photos, and a running total.',
  },
  {
    title: 'EstimateAce Reports: Profit, Tax & CSV',
    url: 'https://youtube.com/shorts/6Unca45yfkQ',
    description: 'Paid work, open invoices, archives, recurring plans, tax totals, and CSV export.',
  },
  {
    title: 'Schedule Jobs on the EstimateAce Calendar',
    url: 'https://youtube.com/shorts/DXei2FdDGQ0',
    description: "Book a visit from an estimate and review the month's appointments.",
  },
  {
    title: 'EstimateAce Profile: Company, Billing & Payments',
    url: 'https://youtube.com/shorts/T7-I-wUBUtI',
    description: 'Company info, billing, crew, and customer payment methods.',
  },
  {
    title: 'Build an AI Estimate from Job Photos',
    url: 'https://youtube.com/shorts/gGBBss66zqM',
    description: 'Upload photos and measurements, and AI drafts the line items.',
  },
  {
    title: 'Add Line Items & Quick Lines in EstimateAce',
    url: 'https://youtube.com/shorts/bfbMQYh8Fpo',
    description: 'Add lines by hand, or use Quick Lines for repeat work.',
  },
  {
    title: 'Send an Estimate & Get Customer Approval',
    url: 'https://youtube.com/shorts/EZOgXPuQPmo',
    description: 'Preview and send a quote, and the customer approves it from their phone.',
  },
  {
    title: 'Convert an Estimate to an Invoice & Get Paid',
    url: 'https://youtube.com/shorts/-l6NTpYyLcs',
    description: 'Turn an approved estimate into an invoice with a payment page.',
  },
  {
    title: 'Schedule a Job from an EstimateAce Quote',
    url: 'https://youtube.com/shorts/Sg3rACDfO4A',
    description: 'Schedule a visit from an estimate and save it to the calendar.',
  },
  {
    title: 'Before & After AI Renderings in EstimateAce',
    url: 'https://youtube.com/shorts/PltGbhu1ctY',
    description: 'Link a site photo to a line and generate a before-and-after rendering.',
  },
  {
    title: 'Collect a Deposit on Approved Estimates in EstimateAce',
    url: 'https://youtube.com/shorts/UdQUO_EMfwk',
    description: 'Set a default deposit, see it on approved estimates, and let customers pay it on their approval page.',
  },
  {
    title: 'Set Up Stripe Connect to Get Paid by Card in EstimateAce',
    url: 'https://youtube.com/shorts/3obkzNHyKyQ',
    description: 'Connect Stripe so customers can pay invoices and deposits by card.',
  },
  {
    title: 'Accept PayPal, Venmo, Zelle & Checks in EstimateAce',
    url: 'https://youtube.com/shorts/2qmELYKWfdY',
    description: 'Add your PayPal, Venmo, Zelle, and check details to the customer payment page.',
  },
  {
    title: 'Set Up the EstimateAce AI Receptionist',
    url: 'https://youtube.com/shorts/itAeAxF3f50',
    description: 'Turn on the AI Receptionist to answer calls and capture new leads.',
  },
  {
    title: 'Add Crew Members & Set Their Access in EstimateAce',
    url: 'https://youtube.com/shorts/ibL4ox7nAok',
    description: 'Invite crew members and choose which tabs each person can see.',
  },
  {
    title: 'Set Up Recurring Payments in EstimateAce',
    url: 'https://youtube.com/shorts/NS-yu72bhw0',
    description: 'Set up recurring payments for repeat customers.',
  },
];

/** Host + path key used to de-dupe catalog URLs against admin-added links. */
export function tutorialVideoUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${host}${path}`;
  } catch {
    return url.trim().toLowerCase();
  }
}
