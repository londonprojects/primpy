/**
 * Which `users` doc a venue link should open. When an owner claims an imported or preview listing,
 * the venue moves to the owner's own doc and the old doc keeps `claimedBy` (the owner's uid).
 * Only the claim functions write that field on a listing, once the claim has completed: a pending
 * or approved request doesn't set it. Same rules as functions/venueClaims.js (tested together).
 */
export type VenueDoc = Record<string, unknown>;

const MAX_HOPS = 2;

/** The venue id this listing moved to when its owner claimed it, or null. */
export function movedVenueId(id: string, d: VenueDoc | null): string | null {
  const to = d?.claimedBy;
  return typeof to === 'string' && to && to !== id ? to : null;
}

/** True for a venue anyone may see: not a preview, unlisted, or moved to its owner's doc. */
export function isPublicVenue(id: string, d: VenueDoc | null): d is VenueDoc {
  if (!d || (d.role !== 'barber' && d.role !== 'admin')) return false;
  if (d.listingStatus === 'preview' || d.listingStatus === 'claimed' || d.listingStatus === 'unlisted') return false;
  return movedVenueId(id, d) === null;
}

/** The public venue a link to `id` should open, following completed claims, or null. */
export async function resolveVenue(
  id: string,
  read: (id: string) => Promise<VenueDoc | null>,
): Promise<{ id: string; data: VenueDoc } | null> {
  let at = id;
  for (let hop = 0; ; hop++) {
    const data = await read(at);
    const to = movedVenueId(at, data);
    if (!to) return isPublicVenue(at, data) ? { id: at, data } : null;
    if (hop >= MAX_HOPS) return null;
    at = to;
  }
}
