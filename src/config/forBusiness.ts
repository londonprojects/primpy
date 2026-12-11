/**
 * Copy for the /for-business landing page (SUPPLY agent). Shared by the page and the Worker's
 * crawler-visible markup (worker/seo.js). Anything marked [TO CONFIRM] is placeholder copy the
 * owner must confirm before launch — see FOR_BUSINESS.pricingPlaceholder in siteContent.ts.
 */
import { FOR_BUSINESS } from './siteContent';
import { cities } from './cities';

export const FOR_BUSINESS_PERKS: { title: string; text: string }[] = [
  {
    title: 'No sign-up or monthly fee',
    text: 'Pay-at-venue bookings cost you nothing. On card bookings you keep 85% — the same for a brand-new client as for a regular.',
  },
  {
    title: 'No new-client premium',
    text: 'We don’t charge more for clients we find you. One simple rate you can plan around.',
  },
  {
    title: 'Real-time availability',
    text: 'Clients only see slots you really have free, and can book several treatments in one go.',
  },
  {
    title: 'Deposits & card payments',
    text: 'Let clients pay at the venue, or take a deposit or full payment online to cut no-shows.',
  },
];

export const FOR_BUSINESS_STEPS: { title: string; text: string }[] = [
  { title: 'Create your business account.', text: 'Your venue name, your name and an email address. It takes two minutes.' },
  { title: 'Add treatments, prices and photos.', text: 'Group your menu, set durations and opening hours, and choose a deposit if you want one.' },
  { title: 'Take bookings.', text: 'Clients book your real free times. You get an email for every new booking, change and cancellation.' },
  { title: 'Get paid.', text: 'Set up payouts once in your dashboard and online payments reach your bank automatically.' },
];

export const FOR_BUSINESS_FAQ: { q: string; a: string }[] = [
  { q: 'How much does Primpy cost?', a: FOR_BUSINESS.pricingPlaceholder },
  {
    q: 'Do you charge more for new clients?',
    a: 'No. Pay-at-venue bookings are free, and on card bookings you keep 85% whether the client is new or a regular.',
  },
  {
    q: 'My venue is already on Primpy. How do I take it over?',
    a: 'Open your venue’s page and tap “Is this your business? Claim it”. We’ll check you’re the owner or manager and send you a link to manage the listing.',
  },
  {
    q: 'How do clients pay?',
    a: 'You choose: pay at the venue, a deposit online, or full payment online. Online payments are paid out to your bank once you’ve set up payouts.',
  },
  {
    q: 'Which cities is Primpy in?',
    a: `We’re live in London and opening in ${cities
      .slice(1)
      .map((c) => c.name)
      .join(', ')}. Venues anywhere in the UK can sign up now.`,
  },
];
