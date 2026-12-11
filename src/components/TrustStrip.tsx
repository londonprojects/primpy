import type { Venue } from '../types';
import { isSpotBookable, PRIMPY_COMPANY_ID } from '../services/spotSlots';

/** Site-wide free-cancellation window — keep in step with the Help & policies page (src/pages/HelpPage.tsx). */
export const DEFAULT_FREE_CANCEL_HOURS = 24;

export function freeCancelHours(venue?: Pick<Venue, 'cancellationHours'> | null): number {
  return venue?.cancellationHours ?? DEFAULT_FREE_CANCEL_HOURS;
}

const ICONS = {
  cancel: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  venue: 'M4 10l8-6 8 6M6 9v11h12V9M10 20v-5h4v5',
  check: 'M5 12.5l4.5 4.5L19 7.5',
};

function cancelText(hours: number): string {
  if (hours === 0) return 'Free cancellation until your appointment';
  if (hours % 24 === 0 && hours >= 48) return `Free cancellation up to ${hours / 24} days before`;
  return `Free cancellation up to ${hours}h before`;
}

/**
 * Small reassurance list near a booking button: free cancellation window (venue's own, else the
 * site default), how payment works, and instant confirmation.
 */
export default function TrustStrip({ venue, compact = false }: { venue: Venue; compact?: boolean }) {
  const card = !venue.example && !!PRIMPY_COMPANY_ID && venue.treatments.some((t) => isSpotBookable(t));
  const items: [keyof typeof ICONS, string][] = [
    ['cancel', cancelText(freeCancelHours(venue))],
    card ? ['lock', 'Secure card payment'] : ['venue', 'Pay at the venue — no card needed'],
    ['check', 'Instant confirmation'],
  ];
  return (
    <ul className={compact ? 'trust-strip compact' : 'trust-strip'} aria-label="Booking with Primpy">
      {items.map(([icon, text]) => (
        <li key={text}>
          <svg className="trust-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d={ICONS[icon]} />
          </svg>
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}
