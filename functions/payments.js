/**
 * Primpy card payments for bookings (Stripe TEST mode only). Pure rules, no Firebase imports,
 * so every money decision here is unit-tested (test/payments.test.js). index.js wires them to
 * Firestore and Stripe.
 *
 * Money route ("separate charges and transfers"):
 *   1. The customer pays Primpy's Stripe account: a deposit or the full price, priced on the
 *      server from the venue's own treatments. The card is only authorised (manual capture).
 *   2. The booking is written inside the venue-day lock. Slot gone -> the authorisation is
 *      cancelled, so nothing is charged. Otherwise the payment is captured.
 *   3. After the appointment (or a late cancellation the venue keeps), the venue's share is
 *      transferred to its Primpy Stripe Express account with an idempotent transfer tied to the
 *      charge (vendor/londonprojects-payments.js). No account yet -> it waits in the ledger.
 *
 * All amounts in this module are integer pence ("minor") unless the name says otherwise.
 */
import { calculateFees } from './vendor/londonprojects-payments.js'
import { VENUE_SHARE_PERCENT } from './spotSlotsSync.js'

export const CURRENCY = 'gbp'
/** Stripe's minimum card charge in GBP. */
export const MIN_CHARGE_MINOR = 30
/** Site default free-cancellation window (keep in step with src/components/TrustStrip.tsx). */
export const DEFAULT_CANCEL_HOURS = 24
/** Hours after the start time before an un-marked booking's money is paid to the venue. */
export const PAYOUT_DELAY_HOURS = 24
/** Marks every Stripe object Primpy creates, so a shared Stripe account never mixes apps. */
export const APP_TAG = 'primpy'

/**
 * Primpy's fee model in the platform's FeeModel shape. Primpy keeps the same share it keeps on
 * Spot Slots bookings (100 - VENUE_SHARE_PERCENT) and pays Stripe's processing fee out of it;
 * the customer pays exactly the listed price. Upstream: add as `fees` on brand `primpy` in
 * londonprojects/platform packages/config.
 */
export const PRIMPY_FEES = Object.freeze({
  platformFeePercent: 100 - VENUE_SHARE_PERCENT,
  serviceFeePercent: 0,
  stripeFeePercent: 0,
  stripeFeeFixedMinor: 0,
  stripeFeeOn: 'base',
  rounding: 'minor',
  hostPayout: 'base-minus-fee',
  currency: CURRENCY,
})

export class PaymentError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/* ---------------- switches and keys ---------------- */

/** The whole feature is off unless PRIMPY_PAYMENTS_ENABLED is exactly "true". */
export const paymentsEnabled = (env = process.env) => env.PRIMPY_PAYMENTS_ENABLED === 'true'

/** Test keys only. There is deliberately no live override in this codebase yet. */
export function assertTestKey(key) {
  const k = String(key ?? '').trim()
  if (!k || k === 'none') throw new PaymentError('failed-precondition', 'Online payments are not set up yet.')
  if (!/^(sk|rk)_test_/.test(k)) throw new PaymentError('failed-precondition', 'Refusing a Stripe key that is not a test-mode key.')
  return k
}

/* ---------------- pricing ---------------- */

export const toMinor = (major) => Math.round((Number(major) || 0) * 100)
export const toMajor = (minor) => Math.round(Number(minor) || 0) / 100

const num = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return null
}

/** Deposit fraction from the venue doc. Mirrors depositFraction() in src/services/venues.ts. */
export function depositFraction(venue = {}) {
  const f = num(venue.depositFraction)
  if (f != null && f > 0 && f < 1) return f
  const p = num(venue.depositPercent) ?? num(venue.barberDepositPercent)
  if (p != null && p > 0 && p < 100) return p / 100
  return null
}

/** Free-cancellation window in hours. Mirrors cancellationHours() in src/services/venues.ts. */
export function cancelHours(venue = {}) {
  const h = num(venue.cancellationHours) ?? num(venue.freeCancellationHours)
  return h != null && h >= 0 && h <= 168 ? Math.round(h) : DEFAULT_CANCEL_HOURS
}

/** What to charge now for `method`. A deposit only exists if the venue set one. */
export function amountDue(method, priceMinor, venue) {
  if (!Number.isInteger(priceMinor) || priceMinor <= 0) throw new PaymentError('failed-precondition', 'This booking has no price to pay online.')
  let amount
  if (method === 'full') amount = priceMinor
  else if (method === 'deposit') {
    const f = depositFraction(venue)
    if (!f) throw new PaymentError('failed-precondition', 'This venue doesn’t take deposits.')
    amount = Math.round(priceMinor * f)
  } else throw new PaymentError('invalid-argument', 'Choose deposit or full payment.')
  if (amount < MIN_CHARGE_MINOR) throw new PaymentError('failed-precondition', 'That amount is too small to pay by card.')
  return amount
}

/* ---------------- time ---------------- */

/** Epoch ms of a London wall-clock date (YYYY-MM-DD) and time (HH:MM), BST-aware. */
export function londonEpoch(date, time) {
  const [y, mo, d] = String(date).split('-').map(Number)
  const [h, mi] = String(time || '00:00').split(':').map(Number)
  const guess = Date.UTC(y, mo - 1, d, h, mi)
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(guess))
      .map((x) => [x.type, x.value]),
  )
  const asLondon = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute)
  return guess - (asLondon - guess)
}

/* ---------------- Stripe objects ---------------- */

/**
 * PaymentIntent create params. Manual capture: the card is held, not charged, until the booking
 * is safely written. Only payment methods that finish on the page (no redirects).
 */
export function paymentIntentParams({ amountMinor, priceMinor, method, uid, venueId, venueName, treatmentIds, date, time, customerId, paymentMethodId = null, saveCard = false }) {
  return {
    amount: amountMinor,
    currency: CURRENCY,
    customer: customerId,
    capture_method: 'manual',
    automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    ...(paymentMethodId ? { payment_method: paymentMethodId } : {}),
    ...(saveCard && !paymentMethodId ? { setup_future_usage: 'on_session' } : {}),
    description: `Primpy ${method === 'deposit' ? 'deposit' : 'booking'}: ${String(venueName || 'venue').slice(0, 80)} ${date} ${time}`,
    statement_descriptor_suffix: 'PRIMPY',
    metadata: {
      app: APP_TAG,
      uid,
      venueId,
      method,
      date,
      time,
      priceMinor: String(priceMinor),
      treatmentIds: treatmentIds.join(',').slice(0, 480),
    },
  }
}

/**
 * The PaymentIntent Stripe returns must be the one we priced, for this customer, and held or paid.
 * `ledger` is primpyPayments/{piId}, written by the server when the intent was created.
 */
export function checkIntent(pi, ledger, { uid = null } = {}) {
  if (!pi || !ledger) throw new PaymentError('failed-precondition', 'Payment not found.')
  if (pi.metadata?.app !== APP_TAG) throw new PaymentError('failed-precondition', 'Payment not found.')
  if (uid && ledger.uid !== uid) throw new PaymentError('permission-denied', 'Payment not found.')
  if (pi.metadata?.uid !== ledger.uid || pi.metadata?.venueId !== ledger.venueId) throw new PaymentError('failed-precondition', 'Payment does not match this booking.')
  if (pi.amount !== ledger.amountMinor || pi.currency !== CURRENCY) throw new PaymentError('failed-precondition', 'Payment amount does not match this booking.')
  if (pi.status === 'requires_capture') return 'held'
  if (pi.status === 'succeeded') return 'paid'
  if (pi.status === 'processing') throw new PaymentError('unavailable', 'Your payment is still processing. We’ll confirm your booking shortly.')
  throw new PaymentError('failed-precondition', 'Your payment didn’t go through. Please try again.')
}

/* ---------------- cancellations and refunds ---------------- */

/** Money Primpy holds for a booking right now. */
export const netPaidMinor = (ledger = {}) => Math.max(0, (ledger.capturedMinor || 0) - (ledger.refundedMinor || 0))

/**
 * How much to refund when a paid booking is cancelled.
 *  - venue / unknown actor: everything (the customer did nothing wrong, or we can't tell).
 *  - customer, at least the venue's cancellation window before the start: everything.
 *  - customer, inside the window: nothing (the venue keeps it; this is what the app tells customers).
 */
export function refundDecision({ appt, venue, ledger, actor, now = Date.now() }) {
  const paid = netPaidMinor(ledger)
  if (paid <= 0) return { refundMinor: 0, reason: 'nothing_paid' }
  if (actor !== 'customer') return { refundMinor: paid, reason: actor === 'venue' ? 'venue_cancelled' : 'cancelled' }
  const hoursLeft = (londonEpoch(appt.date, appt.time) - now) / 3600000
  const window = cancelHours(venue)
  if (hoursLeft >= window) return { refundMinor: paid, reason: 'free_window', hoursLeft, window }
  return { refundMinor: 0, reason: 'late_cancel', hoursLeft, window }
}

/* ---------------- venue payouts ---------------- */

/** The venue's share of what Primpy finally kept, via the platform's calculateFees. */
export function venueShareMinor(netMinor) {
  if (!Number.isInteger(netMinor) || netMinor <= 0) return 0
  return calculateFees(netMinor / 100, PRIMPY_FEES).minor.hostPayout
}

const DONE = new Set(['completed', 'no-show', 'noshow'])

/**
 * Is the venue's share ready to be paid?
 * @returns {{ due: false, why: string } | { due: true, amountMinor: number }}
 */
export function payoutDecision({ appt, ledger, now = Date.now() }) {
  if (!appt) return { due: false, why: 'no_booking' }
  if (ledger.disputed) return { due: false, why: 'disputed' }
  if (ledger.payout?.transferId) return { due: false, why: 'paid' }
  const net = netPaidMinor(ledger)
  if (net <= 0) return { due: false, why: 'nothing_kept' }
  const status = String(appt.status || 'scheduled')
  if (status === 'cancelled') {
    const c = ledger.cancellation
    if (!c) return { due: false, why: 'cancellation_pending' }
    if ((ledger.refundedMinor || 0) < (c.targetRefundedMinor ?? c.refundMinor ?? 0)) return { due: false, why: 'refund_pending' }
  } else if (!DONE.has(status)) {
    if (now < londonEpoch(appt.date, appt.time) + PAYOUT_DELAY_HOURS * 3600000) return { due: false, why: 'not_yet' }
  }
  const amountMinor = venueShareMinor(net)
  return amountMinor > 0 ? { due: true, amountMinor } : { due: false, why: 'nothing_kept' }
}

/* ---------------- webhooks ---------------- */

/** Events the Primpy endpoint should subscribe to (Stripe Dashboard -> Webhooks). */
export const WEBHOOK_EVENTS = [
  'payment_intent.amount_capturable_updated',
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed',
]

const idOf = (v) => (typeof v === 'string' ? v : v?.id ?? null)

/** What a verified Stripe event asks us to do. Pure, so routing is tested without Stripe. */
export function webhookAction(event) {
  const obj = event?.data?.object ?? {}
  switch (event?.type) {
    case 'payment_intent.amount_capturable_updated':
    case 'payment_intent.succeeded':
      if (obj.metadata?.app !== APP_TAG) return { kind: 'ignore', reason: 'not primpy' }
      return { kind: 'finalize', paymentIntentId: obj.id }
    case 'payment_intent.payment_failed':
    case 'payment_intent.canceled':
      if (obj.metadata?.app !== APP_TAG) return { kind: 'ignore', reason: 'not primpy' }
      return { kind: 'failed', paymentIntentId: obj.id, status: obj.status }
    case 'charge.refunded':
      return { kind: 'refunded', paymentIntentId: idOf(obj.payment_intent), refundedMinor: obj.amount_refunded || 0 }
    case 'charge.dispute.created':
      return { kind: 'dispute', paymentIntentId: idOf(obj.payment_intent), open: true }
    case 'charge.dispute.closed':
      return { kind: 'dispute', paymentIntentId: idOf(obj.payment_intent), open: false, status: obj.status }
    default:
      return { kind: 'ignore', reason: 'event type' }
  }
}

/**
 * Appointment payment fields after a refund total changes. Like Spot Slots bookings, `amountPaid`
 * goes down by what was refunded (loyalty.js reverses points when it reaches 0).
 */
export function refundedFields(capturedMinor, refundedMinor) {
  const kept = Math.max(0, capturedMinor - refundedMinor)
  return {
    amountPaid: toMajor(kept),
    refundedAmount: toMajor(refundedMinor),
    paymentStatus: refundedMinor <= 0 ? 'paid' : kept === 0 ? 'refunded' : 'partially_refunded',
  }
}

/** Saved-card view: never more than the customer needs to recognise a card. */
export function cardView(pm) {
  const c = pm?.card ?? {}
  return { id: pm.id, brand: String(c.brand || 'card'), last4: String(c.last4 || ''), exp: c.exp_month && c.exp_year ? `${String(c.exp_month).padStart(2, '0')}/${String(c.exp_year).slice(-2)}` : '' }
}

/** Payment method ids look like pm_...; anything else is refused before reaching Stripe. */
export const PM_RE = /^pm_[A-Za-z0-9]{1,200}$/
export const PI_RE = /^pi_[A-Za-z0-9]{1,200}$/
/** Client-chosen id for one checkout attempt, used in the PaymentIntent idempotency key. */
export const ATTEMPT_RE = /^[A-Za-z0-9_-]{8,64}$/
