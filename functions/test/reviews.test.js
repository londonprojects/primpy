import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeRating,
  ratingChanged,
  recomputeVenueRating,
  summarizeRatings,
  summaryPatch,
  venuesAffected,
} from '../reviews.js'

test('normalizeRating keeps 1–5 numbers and numeric strings only', () => {
  assert.equal(normalizeRating(4), 4)
  assert.equal(normalizeRating('5'), 5)
  assert.equal(normalizeRating(4.5), 4.5)
  for (const bad of [0, 6, -1, NaN, Infinity, '', ' ', 'x', null, undefined, {}, [4]]) {
    assert.equal(normalizeRating(bad), null, String(bad))
  }
})

test('summarizeRatings averages valid ratings and ignores the rest', () => {
  assert.deepEqual(summarizeRatings([]), { barberAverageRating: 0, barberReviewCount: 0 })
  assert.deepEqual(summarizeRatings(undefined), { barberAverageRating: 0, barberReviewCount: 0 })
  assert.deepEqual(summarizeRatings([5, 4, '3', null, 9]), { barberAverageRating: 4, barberReviewCount: 3 })
  assert.deepEqual(summarizeRatings([5, 4, 4]), { barberAverageRating: 4.33, barberReviewCount: 3 })
  assert.deepEqual(summarizeRatings([1]), { barberAverageRating: 1, barberReviewCount: 1 })
})

test('summarizeRatings is order-independent (idempotent recompute)', () => {
  const a = summarizeRatings([5, 3, 4, 2, 5])
  const b = summarizeRatings([2, 5, 5, 4, 3])
  assert.deepEqual(a, b)
})

test('venuesAffected covers both sides of a move and ignores bad ids', () => {
  assert.deepEqual(venuesAffected(null, { barberId: 'v1' }), ['v1'])
  assert.deepEqual(venuesAffected({ barberId: 'v1' }, null), ['v1'])
  assert.deepEqual(venuesAffected({ barberId: 'v1' }, { barberId: 'v2' }).sort(), ['v1', 'v2'])
  assert.deepEqual(venuesAffected({ barberId: 'v1' }, { barberId: 'v1' }), ['v1'])
  assert.deepEqual(venuesAffected({ barberId: 'a/b' }, { barberId: '' }), [])
  assert.deepEqual(venuesAffected({}, { barberId: 7 }), [])
})

test('ratingChanged skips reply-only edits', () => {
  const r = { barberId: 'v', rating: 4, text: 'ok' }
  assert.equal(ratingChanged(null, r), true)
  assert.equal(ratingChanged(r, null), true)
  assert.equal(ratingChanged(r, { ...r, reply: { text: 'thanks' } }), false)
  assert.equal(ratingChanged(r, { ...r, rating: 5 }), true)
  assert.equal(ratingChanged(r, { ...r, rating: '4' }), false)
  assert.equal(ratingChanged(r, { ...r, barberId: 'w' }), true)
})

test('summaryPatch writes only when numbers differ', () => {
  const s = { barberAverageRating: 4.5, barberReviewCount: 2 }
  assert.equal(summaryPatch({ barberAverageRating: 4.5, barberReviewCount: 2, shopName: 'x' }, s), null)
  assert.deepEqual(summaryPatch({ barberAverageRating: 4, barberReviewCount: 1 }, s), s)
  assert.deepEqual(summaryPatch({}, s), s)
})

/** Minimal fake of the admin Firestore surface recomputeVenueRating uses. */
function fakeDb(venues, reviews) {
  const writes = []
  const db = {
    doc: (path) => ({ path }),
    collection: (name) => ({
      where: (field, op, value) => ({
        select: () => ({ name, field, op, value }),
      }),
    }),
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => {
          if (ref.path) {
            const id = ref.path.split('/')[1]
            return { exists: id in venues, data: () => venues[id] }
          }
          const docs = reviews.filter((r) => r[ref.field] === ref.value).map((r) => ({ get: (k) => r[k] }))
          return { docs }
        },
        update: (ref, patch) => {
          writes.push({ path: ref.path, patch })
          Object.assign(venues[ref.path.split('/')[1]], patch)
        },
      }),
  }
  return { db, writes }
}

test('recomputeVenueRating writes the summary once, then is a no-op', async () => {
  const venues = { v1: { shopName: 'V', barberAverageRating: 0, barberReviewCount: 0 } }
  const reviews = [
    { barberId: 'v1', rating: 5 },
    { barberId: 'v1', rating: 4 },
    { barberId: 'v2', rating: 1 },
  ]
  const { db, writes } = fakeDb(venues, reviews)
  const first = await recomputeVenueRating(db, 'v1')
  assert.deepEqual(first, { venueId: 'v1', barberAverageRating: 4.5, barberReviewCount: 2, written: true })
  assert.deepEqual(writes, [{ path: 'users/v1', patch: { barberAverageRating: 4.5, barberReviewCount: 2 } }])
  const second = await recomputeVenueRating(db, 'v1')
  assert.equal(second.written, false)
  assert.equal(writes.length, 1)
})

test('recomputeVenueRating leaves missing venues alone', async () => {
  const { db, writes } = fakeDb({}, [{ barberId: 'gone', rating: 5 }])
  assert.deepEqual(await recomputeVenueRating(db, 'gone'), { venueId: 'gone', skipped: 'no-venue' })
  assert.equal(writes.length, 0)
})
