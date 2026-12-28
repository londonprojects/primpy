import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildFcmMessage, canSendForVenue, collectTokens, dueReminders, lastMinuteMessage, londonToEpoch,
  offerRecipients, parseLastMinuteRequest, reminderMessage, reminderQueryDates, sendToUser,
} from '../push.js'

const H = 3600_000
const at = (iso) => new Date(iso).getTime()
const appt = (over = {}) => ({
  customerId: 'c1', barberId: 'v1', barberName: 'Glow Studio', serviceName: 'Cut & blow-dry',
  date: '2026-12-15', time: '14:00', status: 'scheduled', source: 'primpy-web', createdAt: '2026-12-01T09:00:00.000Z', ...over,
})

test('londonToEpoch is DST-aware', () => {
  assert.equal(londonToEpoch('2026-12-15', '14:00'), at('2026-12-15T14:00:00Z')) // GMT
  assert.equal(londonToEpoch('2026-07-01', '14:00'), at('2026-07-01T13:00:00Z')) // BST
  // Clocks go forward 29 Mar 2026 01:00 GMT; 09:00 that day is BST.
  assert.equal(londonToEpoch('2026-03-29', '09:00'), at('2026-03-29T08:00:00Z'))
  assert.equal(londonToEpoch('2026-03-28', '09:00'), at('2026-03-28T09:00:00Z'))
  // Clocks go back 25 Oct 2026.
  assert.equal(londonToEpoch('2026-10-25', '12:00'), at('2026-10-25T12:00:00Z'))
  assert.equal(londonToEpoch('2026-10-24', '12:00'), at('2026-10-24T11:00:00Z'))
  assert.ok(Number.isNaN(londonToEpoch('15/12/2026', '14:00')))
  assert.ok(Number.isNaN(londonToEpoch('2026-12-15', '2pm')))
})

test('reminderQueryDates covers today..+2 in London, across midnight UTC/BST', () => {
  assert.deepEqual(reminderQueryDates(new Date('2026-12-31T23:30:00Z')), ['2026-12-31', '2027-01-01', '2027-01-02'])
  // 23:30 UTC on 1 Jul is 00:30 BST on 2 Jul.
  assert.deepEqual(reminderQueryDates(new Date('2026-07-01T23:30:00Z')), ['2026-07-02', '2026-07-03', '2026-07-04'])
})

test('bookings from other apps in the shared collection get no reminders', () => {
  const now = at('2026-12-15T12:30:00Z')
  assert.deepEqual(dueReminders(appt({ source: undefined }), now), [])
  assert.deepEqual(dueReminders(appt({ source: 'snip' }), now), [])
  assert.deepEqual(dueReminders(appt({ source: 'spotslots-webhook' }), now), ['hour'])
})

test('day reminder: due inside 24h, not before, not inside 3h', () => {
  const a = appt()
  assert.deepEqual(dueReminders(a, at('2026-12-14T13:00:00Z')), []) // 25h out
  assert.deepEqual(dueReminders(a, at('2026-12-14T14:00:00Z')), ['day']) // exactly 24h
  assert.deepEqual(dueReminders(a, at('2026-12-15T09:00:00Z')), ['day']) // 5h
  assert.deepEqual(dueReminders(a, at('2026-12-15T11:30:00Z')), []) // 2.5h: gap between the two
})

test('hour reminder: due inside 2h, never after the start', () => {
  const a = appt()
  assert.deepEqual(dueReminders(a, at('2026-12-15T12:00:00Z')), ['hour'])
  assert.deepEqual(dueReminders(a, at('2026-12-15T13:59:00Z')), ['hour'])
  assert.deepEqual(dueReminders(a, at('2026-12-15T14:00:00Z')), [])
  assert.deepEqual(dueReminders(a, at('2026-12-15T15:00:00Z')), [])
})

test('uses London time in summer (BST)', () => {
  const a = appt({ date: '2026-07-01', time: '14:00', createdAt: '2026-06-01T09:00:00Z' }) // = 13:00Z
  assert.deepEqual(dueReminders(a, at('2026-07-01T11:30:00Z')), ['hour']) // 1.5h before
  assert.deepEqual(dueReminders(a, at('2026-07-01T10:30:00Z')), []) // 2.5h before
  assert.deepEqual(dueReminders(a, at('2026-06-30T13:00:00Z')), ['day']) // exactly 24h before
  assert.deepEqual(dueReminders(a, at('2026-06-30T12:45:00Z')), []) // 24h15 before
})

test('idempotent per slot; a reschedule re-arms the reminder', () => {
  const now = at('2026-12-15T12:30:00Z')
  assert.deepEqual(dueReminders(appt({ remindersSent: { hour: '2026-12-15T14:00' } }), now), [])
  assert.deepEqual(dueReminders(appt({ remindersSent: { day: '2026-12-15T14:00' } }), now), ['hour'])
  // Moved from 14:00 to 14:30 (rescheduled long ago): the old flag no longer matches.
  assert.deepEqual(
    dueReminders(appt({ time: '14:30', rescheduledAt: '2026-12-10T10:00:00Z', remindersSent: { hour: '2026-12-15T14:00' } }), now),
    ['hour'],
  )
})

test('skips cancelled / completed / no-show and bad data', () => {
  const now = at('2026-12-15T12:30:00Z')
  for (const status of ['cancelled', 'completed', 'no-show', 'noshow']) assert.deepEqual(dueReminders(appt({ status }), now), [])
  assert.deepEqual(dueReminders(appt({ status: 'confirmed' }), now), ['hour'])
  assert.deepEqual(dueReminders(appt({ customerId: undefined }), now), [])
  assert.deepEqual(dueReminders(appt({ time: 'soon' }), now), [])
  assert.deepEqual(dueReminders(null, now), [])
})

test('just-booked: no day reminder if booked <24h ahead, no hour reminder in the first 30 min', () => {
  const a = appt({ createdAt: '2026-12-15T08:00:00Z' }) // booked 6h ahead
  assert.deepEqual(dueReminders(a, at('2026-12-15T09:00:00Z')), [])
  const b = appt({ createdAt: '2026-12-15T12:45:00Z' }) // booked 1h15 ahead
  assert.deepEqual(dueReminders(b, at('2026-12-15T13:00:00Z')), [])
  assert.deepEqual(dueReminders(b, at('2026-12-15T13:20:00Z')), ['hour'])
  // Firestore Timestamp-like createdAt
  const c = appt({ createdAt: { toMillis: () => at('2026-12-15T12:45:00Z') } })
  assert.deepEqual(dueReminders(c, at('2026-12-15T13:00:00Z')), [])
})

test('reminderMessage wording', () => {
  const m = reminderMessage('day', 'a1', appt(), at('2026-12-14T15:00:00Z'))
  assert.equal(m.title, 'Tomorrow at 14:00: Cut & blow-dry')
  assert.equal(m.link, '/booking/a1')
  assert.match(reminderMessage('day', 'a1', appt(), at('2026-12-15T08:00:00Z')).title, /^Today at 14:00/)
  assert.match(reminderMessage('hour', 'a1', appt()).title, /^Coming up at 14:00/)
})

test('collectTokens ignores junk and duplicates', () => {
  assert.deepEqual(collectTokens({ pushTokens: { a: { token: 'x' }, b: { token: 'x' }, c: {}, d: null, e: { token: 5 } } }), [{ id: 'a', token: 'x' }])
  assert.deepEqual(collectTokens({}), [])
  assert.deepEqual(collectTokens(null), [])
})

test('buildFcmMessage has an absolute web link and a relative app link', () => {
  const m = buildFcmMessage(['t'], { title: 'T', body: 'B', link: '/booking/a1', tag: 'x' }, 'https://primpy.app/')
  assert.equal(m.webpush.fcmOptions.link, 'https://primpy.app/booking/a1')
  assert.equal(m.data.link, '/booking/a1')
  assert.deepEqual(m.tokens, ['t'])
})

test('sendToUser reports dead tokens only for unregistered/invalid errors', async () => {
  let sentMsg
  const messaging = {
    sendEachForMulticast: async (msg) => {
      sentMsg = msg
      return {
        successCount: 1,
        responses: [
          { success: true },
          { success: false, error: { code: 'messaging/registration-token-not-registered' } },
          { success: false, error: { code: 'messaging/internal-error' } },
        ],
      }
    },
  }
  const userDoc = { pushTokens: { a: { token: 'ta' }, b: { token: 'tb' }, c: { token: 'tc' } } }
  const r = await sendToUser({ messaging, userDoc, message: { title: 'T', body: 'B', link: '/' }, site: 'https://primpy.app' })
  assert.deepEqual(r, { sent: 1, deadIds: ['b'] })
  assert.deepEqual(sentMsg.tokens, ['ta', 'tb', 'tc'])
  assert.deepEqual(await sendToUser({ messaging: null, userDoc: {}, message: {}, site: '' }), { sent: 0, deadIds: [] })
})

test('last-minute offers: validation, permission, recipients, wording', () => {
  const now = new Date('2026-12-15T10:00:00Z')
  const code = (fn) => { try { fn(); return 'ok' } catch (e) { return e.code } }
  assert.equal(code(() => parseLastMinuteRequest({ venueId: 'v1', date: '2026-12-15', time: '15:00' }, now)), 'ok')
  assert.equal(code(() => parseLastMinuteRequest({ venueId: 'v1', date: '2026-12-15', time: '09:00' }, now)), 'failed-precondition')
  assert.equal(code(() => parseLastMinuteRequest({ venueId: 'v1', date: '2026-12-20', time: '09:00' }, now)), 'failed-precondition')
  assert.equal(code(() => parseLastMinuteRequest({ venueId: 'a/b', date: '2026-12-15', time: '15:00' }, now)), 'invalid-argument')
  assert.equal(code(() => parseLastMinuteRequest(null, now)), 'invalid-argument')

  assert.equal(canSendForVenue({ uid: 'v1', token: {} }, 'v1', { role: 'barber' }), true)
  assert.equal(canSendForVenue({ uid: 'v1', token: {} }, 'v1', { role: 'customer' }), false)
  assert.equal(canSendForVenue({ uid: 'x', token: {} }, 'v1', { role: 'barber' }), false)
  assert.equal(canSendForVenue({ uid: 'x', token: { admin: true } }, 'v1', {}), true)
  assert.equal(canSendForVenue(null, 'v1', { role: 'barber' }), false)

  assert.deepEqual(offerRecipients([{ customerId: 'a' }, { userId: 'b' }, { customerId: 'a' }, { customerId: 'v1' }, {}], 'v1'), ['a', 'b'])

  const req = parseLastMinuteRequest({ venueId: 'v1', date: '2026-12-15', time: '15:00', treatmentName: 'Gel nails', discountText: '20% off' }, now)
  const m = lastMinuteMessage({ shopName: 'Glow' }, req, now)
  assert.equal(m.title, 'Glow: last-minute slot today at 15:00')
  assert.match(m.body, /^Gel nails just opened up — 20% off/)
  assert.equal(m.link, '/venue/v1/book')
})
