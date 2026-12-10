/**
 * Spot Slots booking & Stripe checkout widget integration.
 *
 * Loads https://spotslots.app/embed.js on demand (without `data-button`, so it
 * never injects a floating button over Primpy's own UI) and opens the modal
 * checkout via `window.SpotBook.open(url)`.
 */

const EMBED_ORIGIN = 'https://spotslots.app';
const EMBED_SCRIPT = `${EMBED_ORIGIN}/embed.js`;

export const DEFAULT_SPOTSLOTS_COMPANY_ID: string = (
  import.meta.env.VITE_SPOTSLOTS_COMPANY_ID || ''
).trim();

declare global {
  interface Window {
    SpotBook?: {
      open: (url: string) => boolean;
      close: () => void;
    };
  }
}

let loadPromise: Promise<boolean> | null = null;

/** Load Spot Slots embed.js once. Resolves true if window.SpotBook is ready. */
export function loadSpotSlots(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.SpotBook) return Promise.resolve(true);
  if (!loadPromise) {
    loadPromise = new Promise<boolean>((resolve) => {
      const existing = document.querySelector<HTMLScriptElement>(`script[src="${EMBED_SCRIPT}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve(!!window.SpotBook), { once: true });
        existing.addEventListener('error', () => resolve(false), { once: true });
        return;
      }
      const s = document.createElement('script');
      s.src = EMBED_SCRIPT;
      s.async = true;
      s.onload = () => resolve(!!window.SpotBook);
      s.onerror = () => {
        loadPromise = null;
        resolve(false);
      };
      document.head.appendChild(s);
    });
  }
  return loadPromise;
}

/** Build the Spot Slots embed URL for a company (and optional experience/tour). */
export function spotSlotsEmbedUrl(companyId: string, tourId?: string): string {
  const base = `${EMBED_ORIGIN}/embed/${encodeURIComponent(companyId.trim())}`;
  return tourId ? `${base}?tour=${encodeURIComponent(tourId.trim())}` : base;
}

/** Open the Spot Slots modal checkout; falls back to a new tab if the script cannot load. */
export async function openSpotSlotsBooking(companyId: string, tourId?: string): Promise<void> {
  const url = spotSlotsEmbedUrl(companyId, tourId);
  const ready = await loadSpotSlots();
  if (ready && window.SpotBook?.open(url)) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}
