/**
 * Copy for the /trial landing page (hero, features, how it works, FAQ).
 *
 * Every claim here is backed by code in this repo (see the PR description for the
 * evidence table). Rules for editing:
 *  - Never show how many free accounts are left. Only SPOTS_LEFT_LABEL.
 *  - Say "invoices", not "PDF".
 *  - No testimonials, ratings, user counts or logos.
 *  - Client payments are direct charges on the contractor's own Stripe Connect account.
 *    Apple Pay / Google Pay are NOT claimed for client payments (wallet settings for
 *    connected accounts were not changed). Say "card or bank".
 */
import { PROMO_COVERS_MEMBERSHIP_ONLY } from '@/lib/billing';

export type LandingOffer = 'standard' | '2mo' | '6mo';

/** The only wording used for the 6-month promo's remaining supply. Never add a number. */
export const SPOTS_LEFT_LABEL = 'Limited free accounts left';

export const MONTHLY_PRICE = '$29.99/month';
export const YEARLY_PRICE = '$249/year';

export type HeroCopy = {
  badge: string | null;
  headline: string;
  /** Short phrase shown after the headline in the accent color (e.g. "Free for 6 months."). */
  highlight?: string;
  sub: string;
  cta: string;
  points: string[];
};

export function heroCopy(offer: LandingOffer, trialLabel: string, offerFull: boolean): HeroCopy {
  if (offer === '6mo' && offerFull) {
    return {
      badge: null,
      headline: 'The 6-month free offer is full',
      sub: 'You can still try EstimateAce free with the standard 14-day trial.',
      cta: 'Start the standard free trial',
      points: ['Estimates and invoices', 'AI help', 'Client approval and online payment'],
    };
  }
  if (offer === '6mo') {
    return {
      badge: SPOTS_LEFT_LABEL,
      headline: 'Estimates, invoices and payments.',
      highlight: 'Free for 6 months.',
      sub: 'EstimateAce is the app for contractors to write estimates, get them approved, get paid and stay organized. No credit card needed to start.',
      cta: 'Claim my 6 months free',
      points: ['No credit card needed', 'Cancel anytime', 'Works on your phone or computer'],
    };
  }
  return {
    badge: `${trialLabel} free trial`,
    headline: 'Estimates, invoices and payments.',
    highlight: `Try it free for ${trialLabel === '14-day' ? '14 days' : trialLabel.replace('-month', ' months')}.`,
    sub: 'The app for contractors to write estimates, get them approved, get paid and stay organized. You are not charged until the trial ends, and you can cancel anytime before then.',
    cta: `Start my ${trialLabel} free trial`,
    points: ['Not charged until the trial ends', 'Cancel anytime', 'Works on your phone or computer'],
  };
}

export type FeatureId =
  | 'estimates-invoices'
  | 'ai-help'
  | 'lidar-scan'
  | 'photos'
  | 'approve-pay'
  | 'crew-calendar';

export type Feature = {
  id: FeatureId;
  title: string;
  body: string;
  /** Small honest footnote shown under the body (limits, availability). */
  note?: string;
};

export const FEATURES: Feature[] = [
  {
    id: 'estimates-invoices',
    title: 'Fast estimates and invoices',
    body: 'Build an estimate in minutes, send it to your customer, then turn it into an invoice when the job is done. Choose what your clients see on each line: price only, or quantity and price per unit.',
  },
  {
    id: 'ai-help',
    title: 'AI help',
    body: 'Snap 1 to 5 job photos and add a short note. AI drafts priced line items you can edit, plus before-and-after concept renderings. You stay in control of every number.',
    note: 'Concept renderings are labeled as AI concepts, not photos of finished work.',
  },
  {
    id: 'lidar-scan',
    title: 'LiDAR room scan',
    body: 'Scan a room to fill in floor and wall area, perimeter, ceiling height, and door and window counts. No LiDAR? Type in length, width and height instead.',
    note: 'Scanning works in the EstimateAce iPhone app on LiDAR Pro iPhones (iOS 16+). The App Store listing is coming soon.',
  },
  {
    id: 'photos',
    title: 'Photos clients can tap to enlarge',
    body: 'Attach job photos to the estimate and to individual lines. Your customer taps a photo to open it full screen, swipe between photos and zoom in.',
  },
  {
    id: 'approve-pay',
    title: 'Clients approve and pay online',
    body: 'Your customer opens a link, reviews the estimate, approves it and pays the deposit online by card or bank. Balances can be paid the same way on the invoice.',
    note: 'Online payments run through your own Stripe account. Card processing fees apply.',
  },
  {
    id: 'crew-calendar',
    title: 'Crew, calendar and reminders',
    body: 'Schedule jobs on a calendar, get appointment reminders by text and email, and send customers a morning-of reminder. Add crew logins with permissions you control. Unpaid invoices get follow-up reminders too.',
    note: 'Extra crew seats are billed separately.',
  },
];

export type Step = { n: number; title: string; body: string };

export function steps(offer: LandingOffer): Step[] {
  return [
    {
      n: 1,
      title: 'Create your free account',
      body:
        offer === '6mo'
          ? 'Add your company name and email. No credit card is needed. Confirm your email and your 6 months start.'
          : 'Add your company name and email, then add a card at secure checkout. You are not charged until the trial ends.',
    },
    {
      n: 2,
      title: 'Build your estimate',
      body: 'Add line items yourself, or snap job photos and let AI draft them. Review and edit everything before it goes out.',
    },
    {
      n: 3,
      title: 'Send it, get approved, get paid',
      body: 'Your customer approves online and pays the deposit by card or bank. Turn the estimate into an invoice when the work is done.',
    },
  ];
}

export type FaqItem = { q: string; a: string };

export function faqItems(offer: LandingOffer, trialLabel: string, trialDays: number): FaqItem[] {
  const cardFree = offer === '6mo';
  return [
    {
      q: 'Do I need a credit card?',
      a: cardFree
        ? 'No. The 6-month free trial starts without a credit card.'
        : `A card is added at secure checkout to start your ${trialLabel} trial, but you are not charged until the trial ends and you can cancel anytime before then.`,
    },
    {
      q: cardFree ? 'What happens after the 6 months?' : 'What happens when the trial ends?',
      a: cardFree
        ? `Your ${trialDays}-day trial ends and you will be asked to subscribe to keep using EstimateAce: ${MONTHLY_PRICE} or ${YEARLY_PRICE}. You are never charged automatically, because we do not take a card for this offer. We do not delete your account just because your trial ended.`
        : `Your plan starts at the price you pick, ${MONTHLY_PRICE} or ${YEARLY_PRICE}, unless you cancel before the trial ends.`,
    },
    {
      q: 'Can I cancel anytime?',
      a: 'Yes. You can cancel anytime in Profile > Billing > Manage billing. You are only charged if you subscribe.',
    },
    {
      q: 'What does the free trial include?',
      a: `The full EstimateAce membership, including the AI tools. ${PROMO_COVERS_MEMBERSHIP_ONLY}`,
    },
    {
      q: 'What do I need to use it?',
      a: 'A phone, tablet or computer with a web browser. You can also add EstimateAce to your home screen. LiDAR room scanning needs the iPhone app on a LiDAR Pro iPhone; everywhere else you can type in measurements.',
    },
    {
      q: 'How do my customers pay me?',
      a: 'Clients can approve an estimate and pay the deposit or invoice online by card or bank once you connect your Stripe account. You can also list Venmo, PayPal, Zelle or check.',
    },
  ];
}
