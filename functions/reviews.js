/**
 * Review roll-up for venues (REVIEWS agent).
 *
 * Every write to `reviews/{id}` (Primpy's verified reviews and Snip's older ones) recomputes the
 * venue's `barberAverageRating` and `barberReviewCount` on its `users/{barberId}` doc from ALL of
 * that venue's reviews. Recomputing (rather than incrementing) makes it idempotent: retries,
 * duplicate deliveries and out-of-order events all converge on the same numbers.
 *
 * Pure helpers here; the Firestore trigger in index.js injects the database.
 */

/** A usable star rating (1–5, numbers or numeric strings as older Snip docs may hold), else null. */
export function normalizeRating(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  if (n < 1 || n > 5) return null
  return n
}

/**
 * Pure: summarise a list of raw ratings. Invalid ratings are ignored (not counted).
 * Average rounded to 2 decimals; 0 when there are no reviews.
 */
export function summarizeRatings(ratings) {
  let count = 0
  let sum = 0
  for (const raw of ratings || []) {
    const r = normalizeRating(raw)
    if (r == null) continue
    count += 1
    sum += r
  }
  return { barberAverageRating: count ? Math.round((sum / count) * 100) / 100 : 0, barberReviewCount: count }
}

/** Pure: venue ids whose summary may have changed, from the review's before/after data. */
export function venuesAffected(before, after) {
  const ids = new Set()
  for (const d of [before, after]) {
    const id = d && typeof d.barberId === 'string' ? d.barberId.trim() : ''
    if (id && !id.includes('/')) ids.add(id)
  }
  return [...ids]
}

/** Pure: whether a review write can change the summary (skip e.g. reply-only edits). */
export function ratingChanged(before, after) {
  if (!before || !after) return true
  return before.barberId !== after.barberId || normalizeRating(before.rating) !== normalizeRating(after.rating)
}

/** Pure: the patch to write, or null when the venue doc already holds these numbers. */
export function summaryPatch(venueDoc, summary) {
  if (
    venueDoc &&
    venueDoc.barberAverageRating === summary.barberAverageRating &&
    venueDoc.barberReviewCount === summary.barberReviewCount
  ) {
    return null
  }
  return { barberAverageRating: summary.barberAverageRating, barberReviewCount: summary.barberReviewCount }
}

/**
 * Recompute one venue's summary inside a transaction (reads every review of the venue, then
 * updates the venue doc only if the numbers changed). Missing venue docs are left alone.
 * `db` is a firebase-admin Firestore instance.
 */
export async function recomputeVenueRating(db, venueId) {
  const venueRef = db.doc(`users/${venueId}`)
  const reviewsQuery = db.collection('reviews').where('barberId', '==', venueId).select('rating')
  return db.runTransaction(async (tx) => {
    const [venueSnap, reviewsSnap] = await Promise.all([tx.get(venueRef), tx.get(reviewsQuery)])
    if (!venueSnap.exists) return { venueId, skipped: 'no-venue' }
    const summary = summarizeRatings(reviewsSnap.docs.map((d) => d.get('rating')))
    const patch = summaryPatch(venueSnap.data(), summary)
    if (patch) tx.update(venueRef, patch)
    return { venueId, ...summary, written: Boolean(patch) }
  })
}
