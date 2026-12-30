import test from 'node:test'
import assert from 'node:assert/strict'
import Stripe from 'stripe'
import {
  FEE_POLICY,
  WEBHOOK_EVENTS,
  amountDue,
  assertTestKey,
  cancelHours,
  cardView,
  checkIntent,
  depositFraction,
  londonEpoch,
  paymentIntentParams,
  paymentsEnabled,
  payoutDecision,
  refundDecision,
  refundedFields,
  payoutAmounts,
  webhookAction,
} from '../payments.js'
import { createExpressAccount, createHostTransfer, createOnboardingLink } from '../vendor/londonprojects-payments.js'

const code = (fn) => { try { fn(); return 'ok' } catch (e) { return e.code ?? e.message } }

test('payments are off unless the flag is exactly "true"', () => {
  assert.equal(paymentsEnabled({}), false)
  assert.equal(paymentsEnabled({ PRIMPY_PAYMENTS_ENABLED: '1' }), false)
  assert.equal(paymentsEnabled({ PRIMPY_PAYMENTS_ENABLED: 'TRUE' }), false)
  assert.equal(paymentsEnabled({ PRIMPY_PAYMENTS_ENABLED: 'true' }), true)
})

test('only Stripe test keys are accepted', () => {
  assert.equal(assertTestKey('sk_test_abc'), 'sk_test_abc')
  assert.equal(assertTestKey('rk_test_abc'), 'rk_test_abc')
  for (const k of ['sk_live_abc', 'rk_live_abc', 'none', '', undefined, 'pk_test_abc']) {
    assert.equal(code(() => assertTestKey(k)), 'failed-precondition', String(k))
  }
})

test('deposit settings mirror the web app', () => {
  assert.equal(depositFraction({ depositFraction: 0.2 }), 0.2)
  assert.equal(depositFraction({ depositPercent: 25 }), 0.25)
  assert.equal(depositFraction({ depositPercent: '30' }), 0.3)
  assert.equal(depositFraction({ barberDepositPercent: 10 }), 0.1)
  assert.equal(depositFraction({ depositFraction: 1 }), null)
  assert.equal(depositFraction({ depositPercent: 0 }), null)
  assert.equal(depositFraction({}), null)
  assert.equal(cancelHours({}), 24)
  assert.equal(cancelHours({ cancellationHours: 48 }), 48)
  assert.equal(cancelHours({ freeCancellationHours: 6 }), 6)
  assert.equal(cancelHours({ cancellationHours: 500 }), 24)
})

test('amountDue: full price, venue deposit, and refusals', () => {
  assert.equal(amountDue('full', 4500, {}), 4500)
  assert.equal(amountDue('deposit', 4500, { depositPercent: 20 }), 900)
  assert.equal(amountDue('deposit', 4999, { depositFraction: 0.25 }), 1250)
  assert.equal(code(() => amountDue('deposit', 4500, {})), 'failed-precondition') // venue takes no deposit
  assert.equal(code(() => amountDue('venue', 4500, {})), 'invalid-argument')
  assert.equal(code(() => amountDue('full', 0, {})), 'failed-precondition')
  assert.equal(code(() => amountDue('full', 12.5, {})), 'failed-precondition')
  assert.equal(code(() => amountDue('deposit', 100, { depositPercent: 10 })), 'failed-precondition') // 10p < Stripe minimum
})

test('londonEpoch handles GMT and BST', () => {
  assert.equal(new Date(londonEpoch('2026-12-14', '10:00')).toISOString(), '2026-12-14T10:00:00.000Z')
  assert.equal(new Date(londonEpoch('2026-07-01', '10:00')).toISOString(), '2026-07-01T09:00:00.000Z')
})

test('PaymentIntent is held (manual capture), tagged and priced by the server', () => {
  const p = paymentIntentParams({ amountMinor: 900, priceMinor: 4500, method: 'deposit', uid: 'u1', venueId: 'v1', venueName: 'Glow', treatmentIds: ['a', 'b'], date: '2026-12-15', time: '10:00', customerId: 'cus_1', saveCard: true })
  assert.equal(p.amount, 900)
  assert.equal(p.currency, 'gbp')
  assert.equal(p.capture_method, 'manual')
  assert.equal(p.customer, 'cus_1')
  assert.equal(p.setup_future_usage, 'on_session')
  assert.deepEqual(p.automatic_payment_methods, { enabled: true, allow_redirects: 'never' })
  assert.deepEqual(p.metadata, { app: 'primpy', uid: 'u1', venueId: 'v1', method: 'deposit', date: '2026-12-15', time: '10:00', priceMinor: '4500', treatmentIds: 'a,b' })
  const saved = paymentIntentParams({ amountMinor: 900, priceMinor: 4500, method: 'full', uid: 'u1', venueId: 'v1', treatmentIds: ['a'], date: 'd', time: 't', customerId: 'cus_1', paymentMethodId: 'pm_1', saveCard: true })
  assert.equal(saved.payment_method, 'pm_1')
  assert.equal(saved.setup_future_usage, undefined) // already saved
})

test('checkIntent refuses anything but our own held or paid intent', () => {
  const ledger = { uid: 'u1', venueId: 'v1', amountMinor: 900 }
  const pi = { id: 'pi_1', amount: 900, currency: 'gbp', status: 'requires_capture', metadata: { app: 'primpy', uid: 'u1', venueId: 'v1' } }
  assert.equal(checkIntent(pi, ledger, { uid: 'u1' }), 'held')
  assert.equal(checkIntent({ ...pi, status: 'succeeded' }, ledger), 'paid')
  assert.equal(code(() => checkIntent(pi, ledger, { uid: 'u2' })), 'permission-denied')
  assert.equal(code(() => checkIntent({ ...pi, amount: 1 }, ledger)), 'failed-precondition')
  assert.equal(code(() => checkIntent({ ...pi, currency: 'usd' }, ledger)), 'failed-precondition')
  assert.equal(code(() => checkIntent({ ...pi, metadata: { ...pi.metadata, app: 'tempwell' } }, ledger)), 'failed-precondition')
  assert.equal(code(() => checkIntent({ ...pi, metadata: { ...pi.metadata, venueId: 'v2' } }, ledger)), 'failed-precondition')
  assert.equal(code(() => checkIntent({ ...pi, status: 'requires_payment_method' }, ledger)), 'failed-precondition')
  assert.equal(code(() => checkIntent({ ...pi, status: 'processing' }, ledger)), 'unavailable')
  assert.equal(code(() => checkIntent(pi, null)), 'failed-precondition')
})

test('refunds follow the venue’s cancellation window', () => {
  const appt = { date: '2026-12-16', time: '10:00' } // 10:00 GMT
  const ledger = { capturedMinor: 900, refundedMinor: 0 }
  const at = (iso) => Date.parse(iso)
  // 48h before with the default 24h window: full refund
  assert.deepEqual(refundDecision({ appt, venue: {}, ledger, actor: 'customer', now: at('2026-12-14T10:00:00Z') }).refundMinor, 900)
  // exactly on the window edge counts as free
  assert.equal(refundDecision({ appt, venue: {}, ledger, actor: 'customer', now: at('2026-12-15T10:00:00Z') }).refundMinor, 900)
  // inside the window: the venue keeps it
  const late = refundDecision({ appt, venue: {}, ledger, actor: 'customer', now: at('2026-12-15T12:00:00Z') })
  assert.equal(late.refundMinor, 0)
  assert.equal(late.reason, 'late_cancel')
  // the venue's own window (48h) applies
  assert.equal(refundDecision({ appt, venue: { cancellationHours: 48 }, ledger, actor: 'customer', now: at('2026-12-14T12:00:00Z') }).refundMinor, 0)
  // venue cancels, or we can't tell who did: always a full refund
  assert.equal(refundDecision({ appt, venue: {}, ledger, actor: 'venue', now: at('2026-12-16T09:59:00Z') }).refundMinor, 900)
  assert.equal(refundDecision({ appt, venue: {}, ledger, actor: 'unknown', now: at('2026-12-16T09:59:00Z') }).refundMinor, 900)
  // partial earlier refund: only what is left
  assert.equal(refundDecision({ appt, venue: {}, ledger: { capturedMinor: 900, refundedMinor: 400 }, actor: 'venue' }).refundMinor, 500)
  assert.equal(refundDecision({ appt, venue: {}, ledger: {}, actor: 'customer' }).reason, 'nothing_paid')
})

test('fees: checkout charges the customer exactly the listed price (or deposit), never the fee', () => {
  assert.equal(amountDue('full', 4500, {}), 4500)
  assert.equal(amountDue('full', 20000, {}), 20000)
  assert.equal(amountDue('deposit', 4500, { depositPercent: 20 }), 900)
  assert.equal(FEE_POLICY.newClientPercent, 15)
  assert.equal(FEE_POLICY.newClientCapMinor, 900)
})

test('fees: a new client\'s first paid booking costs the venue 15%, never above £9', () => {
  assert.equal(payoutAmounts(4500, { newClient: true }).commissionMinor, 675) // 15% of £45
  assert.equal(payoutAmounts(6000, { newClient: true }).commissionMinor, 900) // exactly £9 at £60
  assert.equal(payoutAmounts(20000, { newClient: true }).commissionMinor, 900) // 15% of £200 = £30 -> capped at £9
  assert.equal(payoutAmounts(999, { newClient: true }).commissionMinor, 150) // 149.85 -> 150
  for (let p = 1; p <= 100000; p += 37) {
    const c = payoutAmounts(p, { newClient: true }).commissionMinor
    assert.ok(c <= 900 && c <= Math.round(p * 0.15) && c >= 0, `price ${p}`)
  }
  const a = payoutAmounts(4500, { newClient: true, cardFeeMinor: 88 })
  assert.deepEqual(a, { keptMinor: 4500, commissionMinor: 675, cardFeeMinor: 88, payoutMinor: 3737 })
})

test('fees: repeat bookings carry no commission, only the card fee', () => {
  assert.deepEqual(payoutAmounts(4500, { newClient: false, cardFeeMinor: 88 }), { keptMinor: 4500, commissionMinor: 0, cardFeeMinor: 88, payoutMinor: 4412 })
  assert.equal(payoutAmounts(20000, { newClient: false }).commissionMinor, 0)
  assert.equal(payoutAmounts(0, { newClient: true }).payoutMinor, 0)
  // the venue is never asked to pay more than it kept
  assert.equal(payoutAmounts(50, { newClient: true, cardFeeMinor: 100 }).payoutMinor, 0)
})

test('payoutDecision: after the visit, after a kept late cancel, never twice or while disputed', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  const ledger = { capturedMinor: 4500, refundedMinor: 0 }
  const past = { date: '2026-12-18', time: '10:00', status: 'scheduled' }
  assert.deepEqual(payoutDecision({ appt: past, ledger, now }), { due: true, keptMinor: 4500 })
  assert.equal(payoutDecision({ appt: { ...past, date: '2026-12-20', time: '09:00' }, ledger, now }).why, 'not_yet') // < 24h after start
  assert.equal(payoutDecision({ appt: { ...past, date: '2026-12-20', time: '09:00', status: 'completed' }, ledger, now }).due, true)
  assert.equal(payoutDecision({ appt: { ...past, status: 'no-show' }, ledger, now }).due, true)
  assert.equal(payoutDecision({ appt: past, ledger: { ...ledger, disputed: true }, now }).why, 'disputed')
  assert.equal(payoutDecision({ appt: past, ledger: { ...ledger, payout: { transferId: 'tr_1' } }, now }).why, 'paid')
  const cancelled = { ...past, status: 'cancelled' }
  assert.equal(payoutDecision({ appt: cancelled, ledger, now }).why, 'cancellation_pending')
  assert.equal(payoutDecision({ appt: cancelled, ledger: { ...ledger, cancellation: { refundMinor: 4500 } }, now }).why, 'refund_pending')
  assert.equal(payoutDecision({ appt: cancelled, ledger: { ...ledger, refundedMinor: 4500, cancellation: { refundMinor: 4500 } }, now }).why, 'nothing_kept')
  assert.deepEqual(payoutDecision({ appt: cancelled, ledger: { ...ledger, cancellation: { refundMinor: 0 } }, now }), { due: true, keptMinor: 4500 })
  // an earlier partial refund (400) then a cancellation refunding the rest (4100): pending until 4500 refunded
  const partial = { capturedMinor: 4500, refundedMinor: 400, cancellation: { refundMinor: 4100, targetRefundedMinor: 4500 } }
  assert.equal(payoutDecision({ appt: cancelled, ledger: partial, now }).why, 'refund_pending')
  assert.equal(payoutDecision({ appt: cancelled, ledger: { ...partial, refundedMinor: 4500 }, now }).why, 'nothing_kept')
  assert.equal(payoutDecision({ appt: null, ledger, now }).why, 'no_booking')
})

test('webhookAction routes only Primpy intents; charges are matched later by ledger', () => {
  const pi = (type, app = 'primpy') => ({ type, data: { object: { id: 'pi_1', status: 'x', metadata: { app } } } })
  assert.deepEqual(webhookAction(pi('payment_intent.amount_capturable_updated')), { kind: 'finalize', paymentIntentId: 'pi_1' })
  assert.deepEqual(webhookAction(pi('payment_intent.succeeded')), { kind: 'finalize', paymentIntentId: 'pi_1' })
  assert.equal(webhookAction(pi('payment_intent.succeeded', 'tempwell')).kind, 'ignore')
  assert.equal(webhookAction(pi('payment_intent.canceled')).kind, 'failed')
  assert.deepEqual(webhookAction({ type: 'charge.refunded', data: { object: { payment_intent: 'pi_9', amount_refunded: 300 } } }), { kind: 'refunded', paymentIntentId: 'pi_9', refundedMinor: 300 })
  assert.equal(webhookAction({ type: 'charge.dispute.created', data: { object: { payment_intent: { id: 'pi_2' } } } }).paymentIntentId, 'pi_2')
  assert.equal(webhookAction({ type: 'customer.created', data: { object: {} } }).kind, 'ignore')
  for (const t of WEBHOOK_EVENTS) assert.notEqual(webhookAction({ type: t, data: { object: { metadata: { app: 'primpy' } } } }).reason, 'event type', t)
})

test('webhook signatures verify with the Stripe library and fail on tampering', () => {
  const stripe = new Stripe('sk_test_dummy')
  const secret = 'whsec_test_secret'
  const payload = JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded', data: { object: {} } })
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret })
  assert.equal(stripe.webhooks.constructEvent(payload, header, secret).id, 'evt_1')
  assert.throws(() => stripe.webhooks.constructEvent(payload.replace('evt_1', 'evt_2'), header, secret))
  assert.throws(() => stripe.webhooks.constructEvent(payload, header, 'whsec_other'))
})

test('refundedFields and cardView', () => {
  assert.deepEqual(refundedFields(900, 0), { amountPaid: 9, refundedAmount: 0, paymentStatus: 'paid' })
  assert.deepEqual(refundedFields(900, 400), { amountPaid: 5, refundedAmount: 4, paymentStatus: 'partially_refunded' })
  assert.deepEqual(refundedFields(900, 900), { amountPaid: 0, refundedAmount: 9, paymentStatus: 'refunded' })
  assert.deepEqual(cardView({ id: 'pm_1', card: { brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2028 }, billing_details: { email: 'x@y.z' } }), { id: 'pm_1', brand: 'visa', last4: '4242', exp: '08/28' })
})

test('vendored platform helpers: idempotent transfer tied to the charge, Express onboarding', async () => {
  const calls = []
  const stripe = {
    transfers: { create: async (p, o) => { calls.push(['transfer', p, o]); return { id: 'tr_1', amount: p.amount } } },
    accounts: { create: async (p) => { calls.push(['account', p]); return { id: 'acct_1' } } },
    accountLinks: { create: async (p) => { calls.push(['link', p]); return { url: 'https://connect.stripe.com/x' } } },
  }
  assert.deepEqual(
    await createHostTransfer(stripe, { amountMinor: 3825, currency: 'gbp', destination: 'acct_1', bookingId: 'primpy_a1', sourceTransaction: 'ch_1', idempotencyKey: 'primpy-payout-a1' }),
    { transferId: 'tr_1', amountMinor: 3825 },
  )
  assert.deepEqual(calls[0][1], { amount: 3825, currency: 'gbp', destination: 'acct_1', transfer_group: 'booking_primpy_a1', source_transaction: 'ch_1', metadata: { bookingId: 'primpy_a1' } })
  assert.deepEqual(calls[0][2], { idempotencyKey: 'primpy-payout-a1' })
  await assert.rejects(createHostTransfer(stripe, { amountMinor: 1.5, currency: 'gbp', destination: 'a', bookingId: 'b' }))
  assert.equal(await createExpressAccount(stripe, { email: 'v@x.co', brand: 'primpy', userId: 'v1' }), 'acct_1')
  assert.equal(calls[1][1].type, 'express')
  assert.equal(await createOnboardingLink(stripe, { accountId: 'acct_1', refreshUrl: 'r', returnUrl: 'b' }), 'https://connect.stripe.com/x')
})
