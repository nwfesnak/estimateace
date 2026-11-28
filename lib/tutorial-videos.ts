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
    url: 'https://youtube.com/shorts/M-4g9yhxRdg',
  },
  {
    title: 'EstimateAce Estimates Tab: Search & Manage Quotes',
    url: 'https://youtube.com/shorts/-TZKQlvcYn8',
  },
  {
    title: "EstimateAce Invoices Tab: Collect What's Due",
    url: 'https://youtube.com/shorts/7OWgOuCD6kI',
  },
  {
    title: 'Start a New Estimate in EstimateAce',
    url: 'https://youtube.com/shorts/RAvoOzVE0nU',
  },
  {
    title: 'EstimateAce Reports: Profit, Tax & CSV',
    url: 'https://youtube.com/shorts/6Unca45yfkQ',
  },
  {
    title: 'Schedule Jobs on the EstimateAce Calendar',
    url: 'https://youtube.com/shorts/DXei2FdDGQ0',
  },
  {
    title: 'EstimateAce Profile: Company, Billing & Payments',
    url: 'https://youtube.com/shorts/T7-I-wUBUtI',
  },
  {
    title: 'Build an AI Estimate from Job Photos',
    url: 'https://youtube.com/shorts/AXe0-oBt5Oc',
  },
  {
    title: 'Add Line Items & Quick Lines in EstimateAce',
    url: 'https://youtube.com/shorts/bfbMQYh8Fpo',
  },
  {
    title: 'Send an Estimate & Get Customer Approval',
    url: 'https://youtube.com/shorts/EZOgXPuQPmo',
  },
  {
    title: 'Convert an Estimate to an Invoice & Get Paid',
    url: 'https://youtube.com/shorts/-l6NTpYyLcs',
  },
  {
    title: 'Schedule a Job from an EstimateAce Quote',
    url: 'https://youtube.com/shorts/Sg3rACDfO4A',
  },
  {
    title: 'Before & After AI Renderings in EstimateAce',
    url: 'https://youtube.com/shorts/Y0SnuD38_vg',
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
