import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  mapSpotSlotsBookingToAppointment,
  parseWebhookEvent,
  spotSlotsAppointmentId,
  verifySpotSignature,
} from '../spotSlotsWebhook.js'

const SECRET = 'whsec_test_secret_123'
const sign = (body, t, secret = SECRET) => {
  const sig = createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex')
  return `t=${t},v1=${sig}`
}

test('verifySpotSignature validates HMAC-SHA256 and enforces timestamp skew', () => {
  const nowMs = 1_730_000_000_000
  const t = Math.floor(nowMs / 1000)
  const raw = JSON.stringify({ id: 'evt_1', type: 'booking.created' })

  assert.equal(verifySpotSignature(sign(raw, t), raw, SECRET, nowMs), true)
  assert.equal(verifySpotSignature(sign(raw, t), Buffer.from(raw), SECRET, nowMs), true)
  assert.equal(verifySpotSignature(sign(raw, t), raw + ' ', SECRET, nowMs), false)
  assert.equal(verifySpotSignature(sign(raw, t, 'wrong'), raw, SECRET, nowMs), false)
  assert.equal(verifySpotSignature(sign(raw, t - 600), raw, SECRET, nowMs), false)
  assert.equal(verifySpotSignature(sign(raw, t), raw, 'none', nowMs), false)
  assert.equal(verifySpotSignature(undefined, raw, SECRET, nowMs), false)
})

test('parseWebhookEvent validates supported events and ignores unknown types', () => {
  const created = parseWebhookEvent({
    id: 'evt_1',
    type: 'booking.created',
    data: { booking: { id: 'bk_1' } },
  })
  assert.equal(created.ok, true)
  assert.equal(created.ignored, false)
  assert.equal(created.event.bookingId, 'bk_1')

  const unknown = parseWebhookEvent({ id: 'evt_2', type: 'payout.paid', data: {} })
  assert.equal(unknown.ok, true)
  assert.equal(unknown.ignored, true)

  assert.equal(parseWebhookEvent({ type: 'booking.created' }).ok, false)
  assert.equal(parseWebhookEvent({ id: 'evt_3', type: 'booking.created', data: {} }).ok, false)
})

test('mapSpotSlotsBookingToAppointment maps created, deposit, and cancelled bookings', () => {
  const nowIso = '2026-12-10T12:00:00.000Z'
  const event = parseWebhookEvent({
    id: 'evt_10',
    type: 'booking.created',
    data: {
      booking: {
        id: 'Xk3pQ9',
        status: 'confirmed',
        experience: { id: 'exp_1', title: 'Cut & Blow Dry' },
        departure: { date: '2026-12-15', time: '14:30' },
        items: ['1 × Cut & Blow Dry'],
        customer: { name: 'Ana', email: 'Ana@Example.com', phone: '+44 7700 900000' },
        source: 'widget',
        ticketCode: 'K7QM3PZD',
        currency: 'gbp',
        totalCents: 6500,
        paidCents: 1300,
        refundedCents: 0,
        createdAt: '2026-12-10T11:55:00.000Z',
      },
    },
  }).event

  assert.equal(spotSlotsAppointmentId('Xk3pQ9'), 'spotslots_Xk3pQ9')

  const appt = mapSpotSlotsBookingToAppointment(event, {
    venueId: 'venue_1',
    venueName: 'The Glow Bar',
    customerId: 'uid_ana',
    nowIso,
  })
  assert.equal(appt.customerId, 'uid_ana')
  assert.equal(appt.barberId, 'venue_1')
  assert.equal(appt.barberName, 'The Glow Bar')
  assert.equal(appt.serviceName, '1 × Cut & Blow Dry')
  assert.equal(appt.date, '2026-12-15')
  assert.equal(appt.time, '14:30')
  assert.equal(appt.status, 'confirmed')
  assert.equal(appt.price, 65)
  assert.equal(appt.amountPaid, 13)
  assert.equal(appt.paymentMethod, 'deposit')
  assert.equal(appt.source, 'spotslots-webhook')
  assert.equal(appt.customerEmail, 'ana@example.com')

  const cancelledEvent = parseWebhookEvent({
    id: 'evt_11',
    type: 'booking.cancelled',
    data: {
      booking: {
        id: 'Xk3pQ9',
        status: 'cancelled',
        totalCents: 6500,
        paidCents: 6500,
        refundedCents: 6500,
      },
    },
  }).event
  const cancelled = mapSpotSlotsBookingToAppointment(cancelledEvent, { nowIso })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.amountPaid, 0)
  assert.equal(cancelled.paymentMethod, 'full')
})
