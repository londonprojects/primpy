// What account deletion cancels, and that a failed refund stops it.
//   node --test rules-test/accountDeletion.test.mjs      (Node 22.18+ reads the .ts directly)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planDeletion, cancelPaidBookings, RefundFailed } from '../src/utils/accountDeletion.ts'
import { bookingStatus } from '../src/utils/spotSlotsBooking.ts'

const today = '2026-12-01'
const b = (id, over = {}) => ({ id, source: 'primpy-web', status: 'scheduled', date: '2026-12-10', amountPaid: 0, ...over })
const paid = (id, over = {}) => b(id, { amountPaid: 45, paymentIntentId: `pi_${id}`, ...over })
const ids = (list) => list.map((x) => x.id)

test('card-paid bookings go through the server, the rest are cancelled directly', () => {
  const plan = planDeletion([b('free'), paid('card'), paid('confirmed', { status: 'confirmed' }), paid('moved', { status: 'rescheduled' })], today)
  assert.deepEqual(ids(plan.paid), ['card', 'confirmed', 'moved'])
  assert.deepEqual(ids(plan.other), ['free'])
})

test('past, finished and other apps’ bookings are left alone', () => {
  const plan = planDeletion(
    [paid('past', { date: '2026-11-30' }), b('oldfree', { date: '2026-11-30' }), paid('done', { status: 'completed' }),
      b('snip', { source: undefined, status: 'upcoming' }), paid('snippaid', { source: undefined, status: 'confirmed' })],
    today,
  )
  assert.deepEqual(plan, { paid: [], other: [], external: [] })
})

test('a customer cancellation that still shows money is retried; a venue one is not', () => {
  const plan = planDeletion([paid('stuck', { status: 'cancelled', cancelledBy: 'customer' }), paid('venue', { status: 'cancelled' })], today)
  assert.deepEqual(ids(plan.paid), ['stuck'])
})

test('the first failed refund stops, and says how many were already done', async () => {
  const called = []
  const cancel = async (id) => {
    called.push(id)
    if (id === 'two') throw new Error('Stripe down')
  }
  await assert.rejects(cancelPaidBookings([paid('one'), paid('two'), paid('three')], cancel), (e) => e instanceof RefundFailed && e.booking.id === 'two' && e.done === 1)
  assert.deepEqual(called, ['one', 'two'])
})

const spot = (id, over = {}) => b(id, { source: 'spotslots-webhook', amountPaid: 45, ...over })

test('an upcoming Spot Slots booking is reported, never cancelled from here', () => {
  const plan = planDeletion([spot('next'), spot('old', { date: '2026-11-30' }), spot('off', { status: 'cancelled' })], today)
  assert.deepEqual(plan.paid, [])
  assert.deepEqual(plan.other, [])
  assert.deepEqual(ids(plan.external), ['next'])
})

test('a confirmed Spot Slots booking counts as scheduled; nothing else changes', () => {
  assert.equal(bookingStatus({ source: 'spotslots-webhook', status: 'confirmed' }), 'scheduled')
  assert.equal(bookingStatus({ source: 'spotslots-webhook', status: 'cancelled' }), 'cancelled')
  assert.equal(bookingStatus({ source: 'primpy-web', status: 'confirmed' }), 'confirmed')
  assert.equal(bookingStatus({}), 'scheduled')
})
