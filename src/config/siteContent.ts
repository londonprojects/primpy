/**
 * Copy shared by the app and the Worker (worker/seo.js). The Worker puts it in the HTML it serves
 * (title, meta description, canonical, an H1, intro and links) so crawlers that don't run
 * JavaScript see each public page's content; React replaces that markup when it mounts.
 */
import { FEE_PROMISE } from './fees';
import { categories } from './categories';
import { cities } from './cities';

export const ORIGIN = 'https://primpy.app';
export const SITE_NAME = 'Primpy';

export const HOME_HERO = {
  h1: 'Glow up, on your schedule.',
  intro: 'Hair, nails, massage, facials and spa. See real availability and book in two taps.',
};

export const BUSINESS_SIGNUP = {
  h1: 'List your venue on Primpy',
  intro: 'Create a business account to manage your treatments and take bookings.',
};

/** /for-business landing (SUPPLY). Pricing comes from the shared fee policy (config/fees.ts). */
export const FOR_BUSINESS = {
  h1: 'Fill your chair, keep your clients',
  intro:
    `Primpy brings new clients to salons, barbers and spas. ${FEE_PROMISE}`,
  pricing: FEE_PROMISE,
};

/** /city/:slug landing copy (SUPPLY). */
export const cityLanding = (name: string) => ({
  h1: `Beauty & wellness in ${name}`,
  intro: `Book hair, nails, massage, facials and spa treatments in ${name}. See real availability and book in two taps.`,
});

export interface PageSeo {
  title: string;
  /** Meta description, 110–160 characters. */
  description: string;
  h1: string;
  intro: string;
}

/** Public pages that get their own head tags and server-rendered content, and are listed in the sitemap. */
export const PAGE_SEO: Record<string, PageSeo> = {
  '/': {
    title: 'Primpy — Book beauty & wellness near you',
    description:
      'Book hair, nails, massage, facials and spa treatments with Primpy. Browse London venues by treatment, see real availability and book in two taps.',
    ...HOME_HERO,
  },
  ...Object.fromEntries(
    categories.map((c) => [
      `/c/${c.id}`,
      {
        title: `${c.name} in London — book on Primpy`,
        description: `${c.blurb} Find ${c.name.toLowerCase()} venues in London, see real availability and book in two taps.`,
        h1: c.name,
        intro: c.blurb,
      },
    ]),
  ),
  // --- SUPPLY: city landings + for-business ---
  ...Object.fromEntries(
    cities.map((c) => [
      `/city/${c.slug}`,
      {
        title: `Book beauty & wellness in ${c.name} — Primpy`,
        description: `Book hair, nails, massage, facials and spa treatments in ${c.name}. Browse ${c.name} salons, see real availability and book in two taps.`,
        ...cityLanding(c.name),
      },
    ]),
  ),
  '/for-business': {
    title: 'Primpy for business — free to list, never more than £9 for a new client',
    description:
      `List your salon, barbershop or spa on Primpy. ${FEE_PROMISE}`,
    h1: FOR_BUSINESS.h1,
    intro: FOR_BUSINESS.intro,
  },
  // --- end SUPPLY ---
  '/business/signup': {
    title: 'List your venue on Primpy — for business',
    description:
      'List your hair, beauty or wellness venue on Primpy. Create a business account to manage your treatments and take bookings online.',
    ...BUSINESS_SIGNUP,
  },
};

/** Unknown URLs: the Worker serves this with a 404 status, and NotFoundPage shows the same copy. */
export const NOT_FOUND = {
  title: 'Page not found — Primpy',
  h1: 'Bad hair day? This page doesn’t exist',
  intro: 'The link may be old or have a typo in it. Let’s get you back to looking fabulous.',
};

export const INDEXABLE_PATHS = Object.keys(PAGE_SEO);
