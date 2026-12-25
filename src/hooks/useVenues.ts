import { useCallback, useEffect, useState } from 'react';
import type { Venue } from '../types';
import { fetchVenue, fetchVenues } from '../services/venues';

export function useVenues() {
  const [venues, setVenues] = useState<Venue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((force = false) => {
    setLoading(true);
    setError(null);
    fetchVenues(force)
      .then(setVenues)
      .catch((e) => setError(e?.message ?? 'Could not load venues'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return { venues, loading, error, retry: () => load(true) };
}

/**
 * `venue` is null once loaded and not found. `movedTo` is its new id when `id` is an old link to a
 * listing its owner has since claimed.
 */
export function useVenue(id: string | undefined) {
  const [venue, setVenue] = useState<Venue | null>(null);
  // The id `venue` was loaded for: right after `id` changes, `venue` is still the previous one.
  const [loadedId, setLoadedId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoading(true);
    setError(null);
    fetchVenue(id)
      .then((v) => {
        if (!live) return;
        setVenue(v);
        setLoadedId(id);
      })
      .catch((e) => live && setError(e?.message ?? 'Could not load venue'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [id]);

  const movedTo = venue && loadedId === id && venue.id !== id ? venue.id : null;
  return { venue, loading, error, movedTo };
}
