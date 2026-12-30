/**
 * The app's routes, so the Worker can answer 404 for URLs the app has no page for.
 * Mirrors <Routes> in src/App.tsx: add new routes in both (worker/test/routes.test.mjs fails if they differ).
 */
import { categoryById } from '../src/config/categories.ts';
import { cityBySlug } from '../src/config/cities.ts';

export const APP_ROUTES = [
  '/',
  '/c/:category',
  '/city/:slug',
  '/for-business',
  '/claim/:id',
  '/admin/claims',
  '/admin/outreach',
  '/search',
  '/venue/:id',
  '/preview/:id',
  '/venue/:id/book',
  '/venue/:id/book/:treatmentId',
  '/venue/:id/pay',
  '/booked/:id',
  '/appointments',
  '/booking/:id',
  '/review/:id',
  '/account',
  '/account/payments',
  '/account/privacy',
  '/saved',
  '/inbox',
  '/gift',
  '/help',
  '/onboard',
  '/verify',
  '/reset',
  '/login',
  '/register',
  '/business/signup',
  '/business',
  '/business/bookings',
  '/business/treatments',
  '/business/profile',
  '/business/payouts',
  '/business/calendar',
  '/business/clients',
  '/business/insights',
  '/business/hours',
  '/business/reviews',
];

/** Params with a fixed set of values; the pages use the same lookups. Venue and booking ids are only known to Firestore. */
const KNOWN_PARAMS = {
  '/c/:category': categoryById,
  '/city/:slug': cityBySlug,
};

// Case-insensitive with an optional trailing slash, like React Router.
const matchers = APP_ROUTES.map((route) => ({
  re: new RegExp(`^${route.replace(/:\w+/g, '([^/]+)').replace(/\/$/, '')}/*$`, 'i'),
  known: KNOWN_PARAMS[route],
}));

/** Does the app have a page for this pathname? */
export function isAppRoute(pathname) {
  return matchers.some(({ re, known }) => {
    const m = re.exec(pathname);
    return Boolean(m && (!known || known(m[1])));
  });
}
