import { useEffect } from 'react';
import { useAuth } from './context/AuthContext';
import { useUserData } from './context/UserDataContext';

// Cookieless visitor statistics (PostHog, EU). The token is a public, write-only project key.
// persistence: 'memory' stores nothing on the device, so no cookie banner is needed.
const POSTHOG_TOKEN = 'phc_tG9FdZwJuqq6LUNSVPsPCYJLr9zYkLRtEAjbL9UuqR2D';

// Business back office, and links that carry one-time codes, are not tracked
const UNTRACKED = /^\/(business\/(bookings|treatments|profile)|verify|reset)(\/|$)/;

// Signed-in users who have left "Product analytics" off (Account > Privacy) are not tracked
let allowed = true;

export function startAnalytics() {
  import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(POSTHOG_TOKEN, {
        api_host: 'https://eu.i.posthog.com',
        defaults: '2026-08-30',
        persistence: 'memory',
        person_profiles: 'identified_only',
        disable_session_recording: true,
        before_send: (event) => {
          if (!event || !allowed) return null;
          const path = (event.properties?.$pathname as string | undefined) ?? location.pathname;
          return UNTRACKED.test(path) ? null : event;
        },
      });
    })
    .catch(() => {});
}

/** Keeps tracking in step with the signed-in user's Product analytics setting. */
export function AnalyticsPreference() {
  const { user } = useAuth();
  const { extras } = useUserData();
  useEffect(() => {
    allowed = !user || extras.privacy.analytics;
  }, [user, extras.privacy.analytics]);
  return null;
}
