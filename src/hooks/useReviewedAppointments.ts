import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { fetchReviewedAppointmentIds } from '../services/reviews';

/**
 * Booking ids the signed-in user has already reviewed, shared by every component (one fetch per
 * user per session). `markReviewed` updates it straight after posting, without a refetch.
 */
let cache: { uid: string; ids: Promise<string[]> } | null = null;
const listeners = new Set<() => void>();

function load(uid: string): Promise<string[]> {
  if (!cache || cache.uid !== uid) cache = { uid, ids: fetchReviewedAppointmentIds(uid).catch(() => []) };
  return cache.ids;
}

export function markReviewed(uid: string, appointmentId: string) {
  const prev = cache?.uid === uid ? cache.ids : Promise.resolve<string[]>([]);
  cache = { uid, ids: prev.then((ids) => Array.from(new Set([...ids, appointmentId]))) };
  listeners.forEach((l) => l());
}

export function useReviewedAppointments(): { reviewed: string[]; loaded: boolean } {
  const { user } = useAuth();
  const uid = user?.id ?? '';
  const [state, setState] = useState<{ uid: string; ids: string[] } | null>(null);

  useEffect(() => {
    if (!uid) return;
    let live = true;
    const read = () => void load(uid).then((ids) => live && setState({ uid, ids }));
    read();
    listeners.add(read);
    return () => {
      live = false;
      listeners.delete(read);
    };
  }, [uid]);

  const loaded = !!uid && state?.uid === uid;
  return { reviewed: loaded ? state.ids : [], loaded };
}
