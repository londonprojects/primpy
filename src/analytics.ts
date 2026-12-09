import { useEffect } from 'react';
import { useAuth } from './context/AuthContext';
import { useUserData } from './context/UserDataContext';

// Cookieless visitor statistics (PostHog, EU). The token is a public, write-only project key.
// cookieless_mode: 'always' stores nothing on the device, so no cookie banner is needed.
const POSTHOG_TOKEN = 'phc_tG9FdZwJuqq6LUNSVPsPCYJLr9zYkLRtEAjbL9UuqR2D';

// Business back office, and links that carry one-time codes, are not tracked
const UNTRACKED = /^\/(business\/(bookings|treatments|profile)|verify|reset)(\/|$)/;

// Signed-in users who have left "Product analytics" off (Account > Privacy) are not tracked
let allowed = true;

export function startAnalytics() {
  import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(POSTHOG_TOKEN, {
        // Sent through our own domain (/k7, the Worker's PostHog proxy) so ad blockers don't drop it
        api_host: '/k7',
        ui_host: 'https://eu.posthog.com', // links from the toolbar go to PostHog itself, not the proxy
        defaults: '2026-08-30',
        cookieless_mode: 'always',
        person_profiles: 'never',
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
