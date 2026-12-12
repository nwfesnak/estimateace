/**
 * Video links used by the onboarding email series (welcome, day-5 "getting paid", day-7
 * "next steps"). Every URL is one of the built-in tutorials in lib/tutorial-videos.ts (a test
 * keeps them in sync). Copy is Nathan-approved (2026-12-12); change it only with his OK.
 */
import { TUTORIAL_PLAYLIST_URL } from '@/lib/tutorial-videos';

export { TUTORIAL_PLAYLIST_URL };

export type OnboardingVideoLink = { label: string; url: string };

/** Email 1 (welcome): three short videos, in watch order. */
export const WELCOME_VIDEOS: readonly OnboardingVideoLink[] = [
  { label: 'Dashboard: a tour of your home screen', url: 'https://youtu.be/TMFlCe29sh8' },
  {
    label: "New Estimate, Part 1: the top of the estimate and your client's details",
    url: 'https://youtu.be/hCRRkJeMANE',
  },
  { label: 'Profile, Part 1: set up your business info', url: 'https://youtu.be/XQDxBknVDUU' },
];

/** Email 2 (getting paid). */
export const GETTING_PAID_VIDEOS: readonly OnboardingVideoLink[] = [
  {
    label: 'Estimates List: find, open, approve, and organize your estimates, and see where invoices live',
    url: 'https://youtu.be/2mSdmVICOqY',
  },
  {
    label:
      'Profile, Part 4, Client Payments: choose how clients can pay you, like card payments through Stripe, PayPal, Venmo, Zelle, or a mailed check',
    url: 'https://youtu.be/vnHHeP94G8Q',
  },
  {
    label: 'Optional: Reports, Part 1, Profit: see your paid invoices by month',
    url: 'https://youtu.be/1EQXtmyYoZo',
  },
];

/** Email 3 (next steps). */
export const NEXT_STEPS_VIDEOS: readonly OnboardingVideoLink[] = [
  { label: 'Calendar, Part 1: book an appointment from an estimate', url: 'https://youtu.be/atPYW90umsc' },
  {
    label: 'Recurring Charges, Part 1: set up scheduled billing for repeat clients, like weekly or monthly service',
    url: 'https://youtu.be/ldjrrrc2pUw',
  },
  { label: 'Crew Members, Part 1: add a crew member and see how they log in', url: 'https://youtu.be/ok1uBUKJcIo' },
];

/** Line used in the welcome email to point at the in-app tutorials. */
export const IN_APP_TUTORIALS_LINE =
  'You can also find all the tutorials on the Video Tutorials page in the app. Tap Profile in the bottom menu, then open the Video Tutorials tab.';
