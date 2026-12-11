import test from 'node:test'
import assert from 'node:assert/strict'
import { busyRanges, parseBusyRequest } from '../availability.js'

const d = (id, data) => ({ id, data })

test('busy ranges use duration, skip cancelled and merge overlaps', () => {
  const docs = [
    d('a', { time: '10:00', duration: 60, status: 'scheduled' }),
    d('b', { time: '10:30', duration: 45, status: 'confirmed' }),
    d('c', { time: '14:00', status: 'scheduled' }),
    d('x', { time: '16:00', duration: 60, status: 'cancelled' }),
  ]
  assert.deepEqual(busyRanges(docs), [{ start: 600, end: 675 }, { start: 840, end: 870 }])
})

test('ignores the booking being rescheduled and malformed rows', () => {
  const docs = [d('me', { time: '09:00', duration: 60 }), d('bad', { time: '9am' }), d('huge', { time: '12:00', duration: 99999 })]
  assert.deepEqual(busyRanges(docs, 'me'), [{ start: 720, end: 750 }])
})

test('returns no personal fields', () => {
  const [r] = busyRanges([d('a', { time: '11:00', duration: 30, customerId: 'c1', serviceName: 'Cut', notes: 'secret' })])
  assert.deepEqual(Object.keys(r), ['start', 'end'])
})

test('validates input', () => {
  assert.deepEqual(parseBusyRequest({ venueId: 'v1', date: '2026-11-05' }), { venueId: 'v1', date: '2026-11-05', ignoreId: null })
  assert.throws(() => parseBusyRequest({ venueId: '', date: '2026-11-05' }))
  assert.throws(() => parseBusyRequest({ venueId: 'a/b', date: '2026-11-05' }))
  assert.throws(() => parseBusyRequest({ venueId: 'v1', date: '5 Nov' }))
})

/* ---------- VENUETOOLS: opening hours & time off ---------- */
import { venueBlockedRanges, parseDayHours } from '../availability.js'

test('parses day hours', () => {
  assert.deepEqual(parseDayHours('09:00-17:30'), { open: 540, close: 1050 })
  assert.equal(parseDayHours('Closed'), 'closed')
  assert.equal(parseDayHours('17:00-09:00'), null)
  assert.equal(parseDayHours('9-5'), null)
  assert.equal(parseDayHours(undefined), null)
})

test('opening hours block the rest of the day; closed days block all of it', () => {
  const venue = { openingHours: { thursday: '10:00-16:00', friday: 'closed' } }
  // 2026-11-05 is a Thursday
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-05'), [{ start: 0, end: 600 }, { start: 960, end: 1440 }])
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-06'), [{ start: 0, end: 1440 }])
  // Saturday isn't set: unrestricted
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-07'), [])
  assert.deepEqual(venueBlockedRanges({}, '2026-11-07'), [])
  assert.deepEqual(venueBlockedRanges(null, '2026-11-07'), [])
})

test('time off is clipped to the asked day, across several days', () => {
  const venue = {
    timeOff: [
      { start: '2026-11-05T12:00', end: '2026-11-05T13:30', reason: 'Training' },
      { start: '2026-11-09T15:00', end: '2026-11-11T11:00', reason: 'Holiday' },
      { start: 'garbage', end: '2026-11-05T13:00' },
      { start: '2026-11-05T14:00', end: '2026-11-05T13:00' },
      null,
    ],
  }
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-05'), [{ start: 720, end: 810 }])
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-09'), [{ start: 900, end: 1440 }])
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-10'), [{ start: 0, end: 1440 }])
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-11'), [{ start: 0, end: 660 }])
  assert.deepEqual(venueBlockedRanges(venue, '2026-11-12'), [])
})

test('busy ranges merge bookings with blocked time and keep no personal fields', () => {
  const docs = [d('a', { time: '11:30', duration: 60, status: 'scheduled', customerId: 'c' })]
  const blocked = venueBlockedRanges(
    { openingHours: { thursday: '09:00-18:00' }, timeOff: [{ start: '2026-11-05T12:00', end: '2026-11-05T13:00', reason: 'Lunch' }] },
    '2026-11-05',
  )
  assert.deepEqual(busyRanges(docs, null, blocked), [
    { start: 0, end: 540 },
    { start: 690, end: 780 },
    { start: 1080, end: 1440 },
  ])
})
