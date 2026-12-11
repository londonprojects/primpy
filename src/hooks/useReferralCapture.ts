import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { claimPendingReferral, pendingReferral, rememberReferral } from '../services/loyalty';

/**
 * Refer a friend (agent LOYALTY): remembers `?ref=CODE` from any landing URL (localStorage, so it
 * survives the auth modal, social sign-in popups and /onboard), then claims it once a real
 * (non-guest) user is signed in. The server only accepts it for new accounts, once per person.
 */
export function useReferralCapture(): void {
  const { search } = useLocation();
  const { user } = useAuth();
  const tried = useRef<string | null>(null);

  useEffect(() => {
    const ref = new URLSearchParams(search).get('ref');
    if (ref) rememberReferral(ref);
  }, [search]);

  useEffect(() => {
    if (!user || tried.current === user.id || !pendingReferral()) return;
    tried.current = user.id;
    void claimPendingReferral();
  }, [user, search]);
}

/** Mount once inside the router. */
export function ReferralCapture(): null {
  useReferralCapture();
  return null;
}
