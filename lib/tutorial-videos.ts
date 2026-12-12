/**
 * Built-in EstimateAce help videos shown in the Profile tab's Videos section.
 *
 * These are the long-form "EstimateAce Tutorial N: …" videos (Unlisted on
 * YouTube), grouped by app section in watch order. The titles match the
 * YouTube titles exactly. The older vertical Shorts are Private and are no
 * longer listed here.
 */
export type TutorialVideo = {
  /** Video number in the tutorial series (1–20). */
  number: number;
  title: string;
  url: string;
  description?: string;
};

export type TutorialSection = {
  /** App section the videos cover, e.g. "New Estimate". */
  title: string;
  videos: TutorialVideo[];
};

/** Full tutorial playlist ("EstimateAce Tutorials"). */
export const TUTORIAL_PLAYLIST_URL = 'https://www.youtube.com/playlist?list=PLYeS4MSVJuuc';

const video = (number: number, title: string, id: string): TutorialVideo => ({
  number,
  title,
  url: `https://youtu.be/${id}`,
});

export const TUTORIAL_SECTIONS: TutorialSection[] = [
  {
    title: 'Dashboard',
    videos: [video(1, 'EstimateAce Tutorial 1: Dashboard Walkthrough', 'TMFlCe29sh8')],
  },
  {
    title: 'New Estimate',
    videos: [
      video(2, 'EstimateAce Tutorial 2: New Estimate Part 1, Header and Client', 'hCRRkJeMANE'),
      video(3, 'EstimateAce Tutorial 3: New Estimate Part 2, Line Items', 'xGc1Luu9FxY'),
      video(4, 'EstimateAce Tutorial 4: New Estimate Part 3, Totals and Buttons', 'lCksKQg38qM'),
      video(5, 'EstimateAce Tutorial 5: New Estimate Part 4, Photos and Terms', 'cwcnKUrlSK4'),
    ],
  },
  {
    title: 'Estimates',
    videos: [video(6, 'EstimateAce Tutorial 6: Estimates List', '2mSdmVICOqY')],
  },
  {
    title: 'Calendar',
    videos: [
      video(7, 'EstimateAce Tutorial 7: Calendar Part 1, Scheduling Appointments', 'atPYW90umsc'),
      video(8, 'EstimateAce Tutorial 8: Calendar Part 2, Managing Appointments', 'gKkQ5XsxetM'),
    ],
  },
  {
    title: 'Reports',
    videos: [
      video(9, 'EstimateAce Tutorial 9: Reports Part 1, Profit', '1EQXtmyYoZo'),
      video(10, 'EstimateAce Tutorial 10: Reports Part 2, Invoices, Archives and Recurring', 'XH4Mv9YzyLU'),
      video(11, 'EstimateAce Tutorial 11: Reports Part 3, Tax', 'Eq2VRE4GfQY'),
    ],
  },
  {
    title: 'Profile',
    videos: [
      video(12, 'EstimateAce Tutorial 12: Profile Part 1', 'XQDxBknVDUU'),
      video(13, 'EstimateAce Tutorial 13: Profile Part 2', 'AWLhpGgKxcY'),
      video(14, 'EstimateAce Tutorial 14: Profile Part 3', 'KAk8mNavnOg'),
      video(15, 'EstimateAce Tutorial 15: Profile Part 4, Client Payments', 'vnHHeP94G8Q'),
      video(16, 'EstimateAce Tutorial 16: Profile Part 5', 'm9KXthu24NY'),
    ],
  },
  {
    title: 'Recurring Charges',
    videos: [
      video(17, 'EstimateAce Tutorial 17: Recurring Charges Part 1, Setup', 'ldjrrrc2pUw'),
      video(18, 'EstimateAce Tutorial 18: Recurring Charges Part 2, Managing Plans', 'LHZnoOAp2os'),
    ],
  },
  {
    title: 'Crew',
    videos: [
      video(19, 'EstimateAce Tutorial 19: Crew Members Part 1, Adding Crew and Login', 'ok1uBUKJcIo'),
      video(20, 'EstimateAce Tutorial 20: Crew Members Part 2, Permissions and Removing Crew', '23YX7E7vAag'),
    ],
  },
];

/** Flat list of every built-in tutorial, in watch order. */
export const TUTORIAL_VIDEOS: TutorialVideo[] = TUTORIAL_SECTIONS.flatMap((section) => section.videos);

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
