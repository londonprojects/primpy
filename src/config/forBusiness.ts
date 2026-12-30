/**
 * Copy for the /for-business landing page (SUPPLY agent). Shared by the page and the Worker's
 * crawler-visible markup (worker/seo.js). Fees come from the shared fee policy (config/fees.ts).
 */
import { FOR_BUSINESS } from './siteContent';
import { FEE_POLICY, FEE_PROMISE } from './fees';
import { cities } from './cities';

export const FOR_BUSINESS_PERKS: { title: string; text: string }[] = [
  {
    title: 'Free to list, no monthly fee',
    text: FEE_PROMISE,
  },
  {
    title: 'You only pay when we bring you someone new',
    text: `${FEE_POLICY.newClientPercent}% of a new client’s first card booking, capped at £${FEE_POLICY.newClientCapMinor / 100}. Their repeat bookings carry no commission, only the card fee.`,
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
  { q: 'How much does Primpy cost?', a: FOR_BUSINESS.pricing },
  {
    q: 'What do repeat bookings cost?',
    a: `Nothing from Primpy. We take ${FEE_POLICY.newClientPercent}% (never more than £${FEE_POLICY.newClientCapMinor / 100}) only on a new client’s first card booking with you. After that you pay just the card processing fee. Pay-at-venue bookings are free.`,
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
