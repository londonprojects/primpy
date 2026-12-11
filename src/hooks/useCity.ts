import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';
import { cityBySlug, DEFAULT_CITY, type City } from '../config/cities';
import { readLocal, writeLocal } from '../services/localStore';

/**
 * The city the visitor is browsing. `?city=` wins (and is remembered), then the last choice in
 * localStorage (`primpy:city`), then London. Every component using the hook stays in sync.
 */
const KEY = 'city';
const listeners = new Set<() => void>();
let current: string = cityBySlug(readLocal<string>(KEY, ''))?.slug ?? DEFAULT_CITY.slug;

function setStored(slug: string) {
  if (slug === current) return;
  current = slug;
  writeLocal(KEY, slug);
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Remember a city choice without a router (e.g. from a /city/:slug landing page). */
export function rememberCity(slug: string): void {
  const c = cityBySlug(slug);
  if (c) setStored(c.slug);
}

export function useCity(): { city: City; setCity: (slug: string) => void } {
  const [params, setParams] = useSearchParams();
  const stored = useSyncExternalStore(subscribe, () => current, () => current);
  const fromUrl = cityBySlug(params.get('city'));

  // A shared ?city= link also becomes the remembered choice.
  useEffect(() => {
    if (fromUrl) setStored(fromUrl.slug);
  }, [fromUrl]);

  const setCity = useCallback(
    (slug: string) => {
      const c = cityBySlug(slug);
      if (!c) return;
      setStored(c.slug);
      // Keep the URL shareable on pages that already carry a city (or any query).
      const next = new URLSearchParams(window.location.search);
      if (next.has('city') || next.toString()) {
        next.set('city', c.slug);
        setParams(next, { replace: true });
      }
    },
    [setParams],
  );

  return { city: fromUrl ?? cityBySlug(stored) ?? DEFAULT_CITY, setCity };
}
