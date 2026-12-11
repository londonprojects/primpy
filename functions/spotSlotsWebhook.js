/**
 * Pure signature verification, event parsing, payout ledger math, and
 * transactional idempotency helpers for `primpy_spotSlotsWebhook` (Model A).
 *
 * Kept free of Firebase imports so every rule can be unit-tested directly.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { parseExternalRef } from './spotSlotsSync.js'

export const SUPPORTED_EVENTS = new Set(['booking.created', 'booking.updated', 'booking.cancelled'])
export const DEFAULT_PLATFORM_FEE_RATE = 0.15 // 15% Primpy platform cut
const MAX_SKEW_SEC = 300 // 5 minutes

/**
 * Verify `Spot-Signature: t=<unixSec>,v1=<hex>` using HMAC-SHA256 of `${t}.${rawBody}`.
 */
export function verifySpotSignature(header, rawBody, secret, nowMs = Date.now()) {
  if (typeof header !== 'string' || typeof secret !== 'string') return false
  const cleanSecret = secret.trim()
  if (!cleanSecret || cleanSecret === 'none') return false
  if (rawBody === undefined || rawBody === null) return false

  const parts = Object.fromEntries(
    header
      .split(',')
      .map((p) => p.trim().split('='))
      .filter((kv) => kv.length === 2 && kv[0] && kv[1])
      .map(([k, v]) => [k.trim(), v.trim()]),
  )

  const t = Number(parts.t)
  const v1 = parts.v1
  if (!Number.isFinite(t) || !v1 || !/^[0-9a-f]+$/i.test(v1)) return false

  const nowSec = Math.floor(nowMs / 1000)
  if (Math.abs(nowSec - t) > MAX_SKEW_SEC) return false

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)
  const expected = createHmac('sha256', cleanSecret).update(`${t}.${bodyStr}`, 'utf8').digest('hex')
  const a = Buffer.from(expected, 'hex')
  const b = Buffer.from(v1.toLowerCase(), 'hex')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Parse and validate a Spot Slots webhook payload.
 * Returns { ok: true, ignored, event } or { ok: false, error }.
 */
export function parseWebhookEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Webhook payload must be a JSON object.' }
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const type = typeof raw.type === 'string' ? raw.type.trim() : ''
  const booking = raw.data && typeof raw.data === 'object' ? raw.data.booking : null
  const bookingId = booking && typeof booking.id === 'string' ? booking.id.trim() : ''

  if (!id) return { ok: false, error: 'Missing event id.' }
  if (!type) return { ok: false, error: 'Missing event type.' }
  if (!SUPPORTED_EVENTS.has(type)) {
    return { ok: true, ignored: true, event: { id, type } }
  }
  if (!bookingId) return { ok: false, error: 'Missing data.booking.id.' }

  return {
    ok: true,
    ignored: false,
    event: {
      id,
      type,
      created: typeof raw.created === 'string' ? raw.created : null,
      booking,
      bookingId,
      rawPayload: raw,
    },
  }
}

/** Deterministic Firestore doc ID in `appointments` for a Spot Slots booking. */
export const spotSlotsAppointmentId = (bookingId) => `spotslots_${String(bookingId).replace(/\//g, '_')}`

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v) => (typeof v === 'string' ? v.trim() : '')

/**
 * Extract `{ businessId, serviceId, spotExperienceId }` from a Spot Slots booking
 * using `experience.externalRef` / `booking.externalRef` and `experience.id`.
 */
export function resolveBookingTargetFromPayload(booking) {
  const b = booking && typeof booking === 'object' ? booking : {}
  const exp = b.experience && typeof b.experience === 'object' ? b.experience : {}
  const spotExperienceId = str(exp.id) || null
  const refParsed = parseExternalRef(exp.externalRef) || parseExternalRef(b.externalRef)
  return {
    spotExperienceId,
    businessId: refParsed?.businessId || null,
    serviceId: refParsed?.serviceId || null,
  }
}

/**
 * Pure: the venue's share of a booking as Spot Slots reports it in
 * `data.booking.payee` (the venue is a Spot Slots payee; Spot Slots pays it).
 * Null when the booking has no payee block (older bookings, or not linked).
 *
 * `owedCents` is what the venue gets: once paid, what was paid less any
 * reversal; before that, its share of what was kept (a partial refund lowers
 * it in proportion); nothing for a cancelled booking that wasn't paid out, or
 * when Spot Slots says there's nothing to pay (`none`).
 */
export function venueShareFromBooking(b, { paidCents, netPaidCents, isCancelled }) {
  const p = b && typeof b.payee === 'object' && b.payee ? b.payee : null
  if (!p) return null
  const share = Math.max(0, Math.round(num(p.shareCents)))
  const status = str(p.payoutStatus) || 'pending'
  const paid = Math.max(0, Math.round(num(p.paidCents)))
  const reversed = Math.max(0, Math.round(num(p.reversedCents)))
  let owedCents = 0
  if (status === 'paid') owedCents = Math.max(0, paid - reversed)
  else if (status !== 'none' && !isCancelled && paidCents > 0) owedCents = Math.min(share, Math.round((share * netPaidCents) / paidCents))
  return {
    venuePayeeRef: str(p.ref) || null,
    venueSharePercent: num(p.sharePercent),
    venueShareCents: share,
    venuePayoutStatus: status,
    venuePaidCents: paid,
    venuePaidAt: str(p.paidAt) || null,
    venueReversedCents: reversed,
    owedCents,
  }
}

/**
 * Compute the authoritative `spotBookings` payout ledger entry for a webhook event.
 *
 * When Spot Slots pays the venue (the booking carries a `payee` block),
 * `businessOwedCents` is the venue's share from Spot Slots and
 * `platformFeeCents` is everything else (Spot's fee and Primpy's share);
 * `venuePayoutStatus` says whether Spot Slots has paid it yet. Otherwise:
 *
 * - `booking.created`: status `confirmed`, credits `businessOwedCents = paidCents - platformFeeCents`.
 * - `booking.updated`: status `updated` (or `cancelled`), recalculates net paid & owed.
 * - `booking.cancelled`: status `cancelled`, reverses/adjusts `businessOwedCents`, and flags
 *   `voucherSwapped: true` if `data.booking.voucher` is present (customer swapped to a gift card
 *   instead of receiving a cash refund).
 */
export function computeSpotBookingLedger(
  event,
  existing = null,
  {
    businessId = null,
    serviceId = null,
    platformFeeRate = DEFAULT_PLATFORM_FEE_RATE,
    nowIso = new Date().toISOString(),
  } = {},
) {
  const b = event.booking || {}
  const prev = existing || {}
  const dep = b.departure && typeof b.departure === 'object' ? b.departure : {}
  const cust = b.customer && typeof b.customer === 'object' ? b.customer : {}
  const fromPayload = resolveBookingTargetFromPayload(b)

  const totalCents = Math.max(0, Math.round(num(b.totalCents ?? prev.totalCents)))
  const paidCents = Math.max(0, Math.round(num(b.paidCents ?? prev.paidCents)))
  const refundedCents = Math.max(0, Math.round(num(b.refundedCents ?? prev.refundedCents)))
  const netPaidCents = Math.max(0, paidCents - refundedCents)

  const isCancelled = event.type === 'booking.cancelled' || str(b.status).toLowerCase() === 'cancelled'
  const voucher = b.voucher !== undefined && b.voucher !== null ? b.voucher : prev.voucher ?? null
  const voucherSwapped = Boolean(isCancelled && voucher)

  const rate = typeof platformFeeRate === 'number' && platformFeeRate >= 0 && platformFeeRate <= 1
    ? platformFeeRate
    : DEFAULT_PLATFORM_FEE_RATE

  let platformFeeCents = 0
  let businessOwedCents = 0
  if (isCancelled) {
    // Voucher swap: customer holds credit instead of cash refund, so business payout is reversed to 0
    // and flagged via voucherSwapped. Cash refund: business is only owed on any unrefunded retained portion.
    if (!voucherSwapped && netPaidCents > 0) {
      platformFeeCents = Math.round(netPaidCents * rate)
      businessOwedCents = Math.max(0, netPaidCents - platformFeeCents)
    }
  } else if (netPaidCents > 0) {
    platformFeeCents = Math.round(netPaidCents * rate)
    businessOwedCents = Math.max(0, netPaidCents - platformFeeCents)
  }

  const venue = venueShareFromBooking(b, { paidCents, netPaidCents, isCancelled })
  if (venue) {
    businessOwedCents = venue.owedCents
    platformFeeCents = Math.max(0, netPaidCents - venue.owedCents)
  }

  const status = isCancelled ? 'cancelled' : event.type === 'booking.updated' ? 'updated' : 'confirmed'

  return {
    spotBookingId: event.bookingId,
    businessId: businessId || fromPayload.businessId || prev.businessId || null,
    serviceId: serviceId || fromPayload.serviceId || prev.serviceId || null,
    spotExperienceId: fromPayload.spotExperienceId || prev.spotExperienceId || null,
    status,
    currency: str(b.currency).toLowerCase() || prev.currency || 'gbp',
    totalCents,
    paidCents,
    refundedCents,
    platformFeeCents,
    businessOwedCents,
    ...(venue
      ? {
          paidBy: 'spotslots',
          venuePayeeRef: venue.venuePayeeRef,
          venueSharePercent: venue.venueSharePercent,
          venueShareCents: venue.venueShareCents,
          venuePayoutStatus: venue.venuePayoutStatus,
          venuePaidCents: venue.venuePaidCents,
          venuePaidAt: venue.venuePaidAt,
          venueReversedCents: venue.venueReversedCents,
        }
      : {}),
    voucherSwapped,
    voucher,
    customerEmail: str(cust.email).toLowerCase() || prev.customerEmail || null,
    startsAt: str(dep.startsAt) || prev.startsAt || null,
    lastEventId: event.id,
    rawPayload: event.rawPayload ?? b,
    updatedAt: nowIso,
  }
}

/**
 * Pure idempotent processor used by both the Cloud Function and unit tests.
 * `store` provides:
 *   - `hasEvent(eventId) -> Promise<boolean>`
 *   - `saveEvent(eventId, meta) -> Promise<void>`
 *   - `getBooking(bookingId) -> Promise<object | null>`
 *   - `saveBooking(bookingId, ledger) -> Promise<void>`
 */
export async function applyWebhookEventIdempotent(
  event,
  store,
  { businessId = null, serviceId = null, platformFeeRate = DEFAULT_PLATFORM_FEE_RATE, nowIso = new Date().toISOString() } = {},
) {
  if (await store.hasEvent(event.id)) {
    return { duplicate: true, ledger: null }
  }
  const existing = await store.getBooking(event.bookingId)
  const ledger = computeSpotBookingLedger(event, existing, {
    businessId,
    serviceId,
    platformFeeRate,
    nowIso,
  })
  await store.saveBooking(event.bookingId, ledger)
  await store.saveEvent(event.id, {
    id: event.id,
    type: event.type,
    bookingId: event.bookingId,
    processedAt: nowIso,
  })
  return { duplicate: false, ledger }
}

/**
 * Map a Spot Slots booking object into the Firestore `appointments` shape
 * that Primpy reads in `src/services/appointments.ts`.
 *
 * Uses `source: 'spotslots-webhook'` (not `'primpy-web'`) so Primpy's own
 * Resend email triggers do not double-email customers (Spot Slots emails them).
 */
export function mapSpotSlotsBookingToAppointment(
  event,
  { venueId = 'spotslots', venueName = '', customerId = null, serviceId = '', nowIso = new Date().toISOString() } = {},
) {
  const b = event.booking || {}
  const exp = b.experience && typeof b.experience === 'object' ? b.experience : {}
  const dep = b.departure && typeof b.departure === 'object' ? b.departure : {}
  const cust = b.customer && typeof b.customer === 'object' ? b.customer : {}

  const totalCents = Math.max(0, num(b.totalCents))
  const paidCents = Math.max(0, num(b.paidCents))
  const refundedCents = Math.max(0, num(b.refundedCents))
  const netPaidCents = Math.max(0, paidCents - refundedCents)

  const paymentMethod =
    paidCents > 0 && totalCents > 0 && paidCents >= totalCents
      ? 'full'
      : paidCents > 0
        ? 'deposit'
        : 'venue'

  const cancelled = event.type === 'booking.cancelled' || str(b.status).toLowerCase() === 'cancelled'
  const items = Array.isArray(b.items) ? b.items.map(str).filter(Boolean) : []
  const serviceName = items.join(', ') || str(exp.title) || 'Treatment'
  const resolvedServiceId = serviceId || str(exp.id)

  return {
    customerId: customerId || null,
    userId: customerId || null,
    barberId: venueId,
    barberName: venueName || str(exp.title) || 'Venue',
    serviceId: resolvedServiceId,
    serviceIds: resolvedServiceId ? [resolvedServiceId] : [],
    serviceName: serviceName.slice(0, 500),
    date: str(dep.date),
    time: str(dep.time),
    status: cancelled ? 'cancelled' : 'confirmed',
    price: Math.round(totalCents) / 100,
    amountPaid: Math.round(netPaidCents) / 100,
    paymentMethod,
    currency: str(b.currency).toLowerCase() || 'gbp',
    customerName: str(cust.name) || null,
    customerEmail: str(cust.email).toLowerCase() || null,
    customerPhone: str(cust.phone) || null,
    spotSlotsBookingId: event.bookingId,
    spotExperienceId: str(exp.id) || null,
    spotSlotsTicketCode: str(b.ticketCode) || null,
    spotSlotsSource: str(b.source) || null,
    source: 'spotslots-webhook',
    createdAt: str(b.createdAt) || nowIso,
    updatedAt: nowIso,
  }
}
