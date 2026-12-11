import { Link } from 'react-router-dom';
import type { Venue } from '../types';

/**
 * "Is this your business? Claim it" for venues imported by the listing API that no owner has
 * claimed yet (`venue.claimable`, see src/services/venues.ts). Renders nothing otherwise.
 * Mount it on the venue page, e.g. at the end of the About / location section.
 */
export default function ClaimListingLink({ venue, className }: { venue: Pick<Venue, 'id' | 'claimable' | 'example'>; className?: string }) {
  if (!venue.claimable || venue.example) return null;
  return (
    <p className={`claim-link${className ? ` ${className}` : ''}`}>
      <span>Is this your business?</span>{' '}
      <Link to={`/claim/${encodeURIComponent(venue.id)}`}>Claim it for free</Link>
    </p>
  );
}
