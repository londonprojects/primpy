import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  applyWebhookEventIdempotent,
  computeSpotBookingLedger,
  mapSpotSlotsBookingToAppointment,
  parseWebhookEvent,
  resolveBookingTargetFromPayload,
  spotSlotsAppointmentId,
  venueShareFromBooking,
  verifySpotSignature,
} from '../spotSlotsWebhook.js'

const SECRET = 'whsec_test_secret_123'
const sign = (body, t, secret = SECRET) => {
  const sig = createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex')
  return `t=${t},v1=${sig}`
}

test('verifySpotSignature validates HMAC-SHA256 and rejects tampered body or expired timestamp', () => {
  const nowMs = 1_730_000_000_000
  const t = Math.floor(nowMs / 1000)
  const raw = JSON.stringify({ id: 'evt_1', type: 'booking.created' })

  assert.equal(verifySpotSignature(sign(raw, t), raw, SECRET, nowMs), true)
  assert.equal(verifySpotSignature(sign(raw, t), Buffer.from(raw), SECRET, nowMs), true)
  // Tampered body
  assert.equal(verifySpotSignature(sign(raw, t), raw + ' ', SECRET, nowMs), false)
  // Wrong secret
  assert.equal(verifySpotSignature(sign(raw, t, 'wrong'), raw, SECRET, nowMs), false)
  // Expired timestamp (> 5 minutes old)
  assert.equal(verifySpotSignature(sign(raw, t - 301), raw, SECRET, nowMs), false)
  // Disabled secret / missing header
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

test('webhook idempotency: duplicate event.id does not double-credit businessOwedCents', async () => {
  const events = new Map()
  const bookings = new Map()
  let totalCredited = 0

  const store = {
    hasEvent: async (id) => events.has(id),
    saveEvent: async (id, meta) => { events.set(id, meta) },
    getBooking: async (id) => bookings.get(id) || null,
    saveBooking: async (id, ledger) => {
      const prevOwed = bookings.get(id)?.businessOwedCents ?? 0
      totalCredited += ledger.businessOwedCents - prevOwed
      bookings.set(id, ledger)
    },
  }

  const event = parseWebhookEvent({
    id: 'evt_dup_1',
    type: 'booking.created',
    data: {
      booking: {
        id: 'bk_100',
        status: 'confirmed',
        experience: { id: 'exp_1', externalRef: 'primpy-biz-biz42-svc-svc7' },
        departure: { startsAt: '2026-12-20T10:00:00.000Z', date: '2026-12-20', time: '10:00' },
        customer: { email: 'client@example.com' },
        currency: 'gbp',
        totalCents: 10000,
        paidCents: 10000,
        refundedCents: 0,
      },
    },
  }).event

  const first = await applyWebhookEventIdempotent(event, store, { platformFeeRate: 0.15 })
  assert.equal(first.duplicate, false)
  assert.equal(first.ledger.businessId, 'biz42')
  assert.equal(first.ledger.serviceId, 'svc7')
  assert.equal(first.ledger.platformFeeCents, 1500)
  assert.equal(first.ledger.businessOwedCents, 8500)
  assert.equal(totalCredited, 8500)

  // Replay exact same event.id -> ignored, businessOwedCents unchanged.
  const second = await applyWebhookEventIdempotent(event, store, { platformFeeRate: 0.15 })
  assert.equal(second.duplicate, true)
  assert.equal(second.ledger, null)
  assert.equal(totalCredited, 8500)
  assert.equal(bookings.get('bk_100').businessOwedCents, 8500)
})

test('booking.created -> booking.cancelled ledger math (cash refund & voucher swap)', () => {
  const now1 = '2026-12-10T10:00:00.000Z'
  const createdEvt = parseWebhookEvent({
    id: 'evt_create',
    type: 'booking.created',
    data: {
      booking: {
        id: 'bk_200',
        status: 'confirmed',
        experience: { id: 'exp_9', externalRef: 'primpy-biz-salon1-svc-cut1' },
        departure: { startsAt: '2026-12-22T14:00:00.000Z' },
        customer: { email: 'guest@example.com' },
        currency: 'gbp',
        totalCents: 6000,
        paidCents: 6000,
        refundedCents: 0,
      },
    },
  }).event

  const created = computeSpotBookingLedger(createdEvt, null, { platformFeeRate: 0.15, nowIso: now1 })
  assert.equal(created.status, 'confirmed')
  assert.equal(created.platformFeeCents, 900)
  assert.equal(created.businessOwedCents, 5100)
  assert.equal(created.voucherSwapped, false)

  // Case A: full cash refund on cancellation -> owed reverses to 0.
  const cancelCashEvt = parseWebhookEvent({
    id: 'evt_cancel_cash',
    type: 'booking.cancelled',
    data: {
      booking: {
        id: 'bk_200',
        status: 'cancelled',
        totalCents: 6000,
        paidCents: 6000,
        refundedCents: 6000,
      },
    },
  }).event
  const cancelledCash = computeSpotBookingLedger(cancelCashEvt, created, { platformFeeRate: 0.15 })
  assert.equal(cancelledCash.status, 'cancelled')
  assert.equal(cancelledCash.businessOwedCents, 0)
  assert.equal(cancelledCash.platformFeeCents, 0)
  assert.equal(cancelledCash.voucherSwapped, false)
  assert.equal(cancelledCash.businessId, 'salon1')
  assert.equal(cancelledCash.serviceId, 'cut1')

  // Case B: cancellation with voucher swap -> owed reverses to 0 and voucherSwapped flagged true.
  const cancelVoucherEvt = parseWebhookEvent({
    id: 'evt_cancel_voucher',
    type: 'booking.cancelled',
    data: {
      booking: {
        id: 'bk_200',
        status: 'cancelled',
        totalCents: 6000,
        paidCents: 6000,
        refundedCents: 0,
        voucher: { code: 'GIFT-999', amountCents: 6000 },
      },
    },
  }).event
  const cancelledVoucher = computeSpotBookingLedger(cancelVoucherEvt, created, { platformFeeRate: 0.15 })
  assert.equal(cancelledVoucher.status, 'cancelled')
  assert.equal(cancelledVoucher.voucherSwapped, true)
  assert.deepEqual(cancelledVoucher.voucher, { code: 'GIFT-999', amountCents: 6000 })
  assert.equal(cancelledVoucher.businessOwedCents, 0)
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
        experience: { id: 'exp_1', title: 'The Glow Bar — Cut & Blow Dry' },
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
    serviceId: 'svc-0',
    nowIso,
  })
  assert.equal(appt.customerId, 'uid_ana')
  assert.equal(appt.barberId, 'venue_1')
  assert.equal(appt.serviceId, 'svc-0')
  assert.equal(appt.spotExperienceId, 'exp_1')
  assert.equal(appt.price, 65)
  assert.equal(appt.amountPaid, 13)
  assert.equal(appt.paymentMethod, 'deposit')
  assert.equal(appt.source, 'spotslots-webhook')
})

test('resolveBookingTargetFromPayload reads the current primpy-<businessId>-<serviceId> externalRef', () => {
  const target = resolveBookingTargetFromPayload({
    experience: { id: 'exp_5', externalRef: 'primpy-OjsSIgGrGOU4Da9yu7TXeXqT7GD3-svc-1793058131822' },
  })
  assert.deepEqual(target, {
    spotExperienceId: 'exp_5',
    businessId: 'OjsSIgGrGOU4Da9yu7TXeXqT7GD3',
    serviceId: 'svc-1793058131822',
  })
})

test('a booking Spot Slots pays the venue for: the ledger owes the venue its Spot Slots share', () => {
  const evt = (type, over = {}, payee = {}) =>
    parseWebhookEvent({
      id: `evt_${type}_${JSON.stringify(over).length}_${JSON.stringify(payee).length}`,
      type,
      data: {
        booking: {
          id: 'bk_300',
          status: type === 'booking.cancelled' ? 'cancelled' : 'confirmed',
          experience: { id: 'exp_9', externalRef: 'primpy-salon1-svc-cut1' },
          currency: 'gbp',
          totalCents: 10000,
          paidCents: 10000,
          refundedCents: 0,
          payee: { ref: 'primpy-salon1', sharePercent: 85, shareCents: 7225, payoutStatus: 'pending', paidCents: 0, paidAt: null, reversedCents: 0, ...payee },
          ...over,
        },
      },
    }).event

  const created = computeSpotBookingLedger(evt('booking.created'), null, { platformFeeRate: 0.15 })
  assert.equal(created.businessOwedCents, 7225)
  assert.equal(created.platformFeeCents, 2775)
  assert.equal(created.paidBy, 'spotslots')
  assert.equal(created.venuePayoutStatus, 'pending')
  assert.equal(created.venueShareCents, 7225)
  assert.equal(created.venuePayeeRef, 'primpy-salon1')

  // A partial refund lowers the share in proportion.
  const refunded = computeSpotBookingLedger(evt('booking.updated', { refundedCents: 2500 }), created)
  assert.equal(refunded.businessOwedCents, 5419)

  // Paid out by Spot Slots: what was actually paid, less any reversal.
  const paid = computeSpotBookingLedger(
    evt('booking.updated', {}, { payoutStatus: 'paid', paidCents: 7225, paidAt: '2026-12-11T09:00:00.000Z' }),
    created,
  )
  assert.equal(paid.businessOwedCents, 7225)
  assert.equal(paid.venuePaidCents, 7225)
  assert.equal(paid.venuePaidAt, '2026-12-11T09:00:00.000Z')
  const reversed = computeSpotBookingLedger(
    evt('booking.updated', { refundedCents: 5000 }, { payoutStatus: 'paid', paidCents: 7225, reversedCents: 3613 }),
    paid,
  )
  assert.equal(reversed.businessOwedCents, 3612)

  // Cancelled before it was paid out: nothing to the venue. Nothing to pay: nothing either.
  assert.equal(computeSpotBookingLedger(evt('booking.cancelled'), created).businessOwedCents, 0)
  assert.equal(computeSpotBookingLedger(evt('booking.updated', {}, { payoutStatus: 'none' }), created).businessOwedCents, 0)
})

test('venueShareFromBooking is null without a payee block, so older bookings keep the old math', () => {
  assert.equal(venueShareFromBooking({}, { paidCents: 100, netPaidCents: 100, isCancelled: false }), null)
  const legacy = computeSpotBookingLedger(
    parseWebhookEvent({
      id: 'evt_legacy',
      type: 'booking.created',
      data: { booking: { id: 'bk_1', currency: 'gbp', totalCents: 6000, paidCents: 6000, refundedCents: 0 } },
    }).event,
    null,
    { platformFeeRate: 0.15 },
  )
  assert.equal(legacy.businessOwedCents, 5100)
  assert.equal(legacy.paidBy, undefined)
})

