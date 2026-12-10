/**
 * Spot Slots Model A booking & Stripe checkout widget integration.
 *
 * Primpy is the single Spot Slots company (`PRIMPY_COMPANY_ID`). Each business
 * service is synced to a Spot Slots Experience (`service.spotExperienceId`), and
 * Pay/Book buttons open the Spot Slots popup targeted directly to `?tour=<spotExperienceId>`.
 *
 * Loads https://spotslots.app/embed.js once in root layout with `data-company`
 * and WITHOUT `data-button` so Primpy renders its own Pay/Book buttons.
 */

const EMBED_ORIGIN = 'https://spotslots.app';
const EMBED_SCRIPT = `${EMBED_ORIGIN}/embed.js`;

export const PRIMPY_COMPANY_ID: string = (
  import.meta.env.NEXT_PUBLIC_SPOTSLOTS_COMPANY_ID ||
  import.meta.env.VITE_SPOTSLOTS_COMPANY_ID ||
  ''
).trim();

/** Backwards-compatible alias. */
export const DEFAULT_SPOTSLOTS_COMPANY_ID = PRIMPY_COMPANY_ID;

declare global {
  interface Window {
    SpotBook?: {
      open: (url: string) => boolean;
      close: () => void;
    };
  }
}

let loadPromise: Promise<boolean> | null = null;

/** Load Spot Slots embed.js once with `data-company` (and no `data-button`). */
export function loadSpotSlots(companyId = PRIMPY_COMPANY_ID): Promise<boolean> {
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
      if (companyId) s.setAttribute('data-company', companyId);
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
export function spotSlotsEmbedUrl(companyId: string, spotExperienceId?: string | null): string {
  const base = `${EMBED_ORIGIN}/embed/${encodeURIComponent(companyId.trim())}`;
  const tour = spotExperienceId?.trim();
  return tour ? `${base}?tour=${encodeURIComponent(tour)}` : base;
}

/** Open the Spot Slots modal checkout; falls back to a new tab if the script cannot load. */
export async function openSpotSlotsBooking(companyId: string, spotExperienceId?: string | null): Promise<boolean> {
  if (!companyId.trim()) return false;
  const url = spotSlotsEmbedUrl(companyId, spotExperienceId);
  const ready = await loadSpotSlots(companyId);
  if (ready && window.SpotBook?.open(url)) return true;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Open the Spot Slots popup targeted to ONE specific synced service (`?tour=<spotExperienceId>`).
 * Returns false if `spotExperienceId` or `PRIMPY_COMPANY_ID` is missing.
 */
export async function openSpotSlotsService(
  spotExperienceId: string | null | undefined,
  companyId = PRIMPY_COMPANY_ID,
): Promise<boolean> {
  if (!spotExperienceId?.trim() || !companyId.trim()) return false;
  return openSpotSlotsBooking(companyId, spotExperienceId);
}
