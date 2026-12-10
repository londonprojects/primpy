/**
 * Pure signature verification, event parsing, and appointment mapping helpers
 * for `primpy_spotSlotsWebhook` (Spot Slots → Primpy Firestore `appointments`).
 *
 * Kept free of Firebase imports so every rule can be unit-tested directly.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export const SUPPORTED_EVENTS = new Set(['booking.created', 'booking.updated', 'booking.cancelled'])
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
 * Returns { ok: true, event } or { ok: false, error }.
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
    },
  }
}

/** Deterministic Firestore doc ID in `appointments` for a Spot Slots booking. */
export const spotSlotsAppointmentId = (bookingId) => `spotslots_${String(bookingId).replace(/\//g, '_')}`

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v) => (typeof v === 'string' ? v.trim() : '')

/**
 * Map a Spot Slots booking object into the Firestore `appointments` shape
 * that Primpy reads in `src/services/appointments.ts`.
 *
 * Uses `source: 'spotslots-webhook'` (not `'primpy-web'`) so Primpy's own
 * Resend email triggers do not double-email customers (Spot Slots emails them).
 */
export function mapSpotSlotsBookingToAppointment(
  event,
  { venueId = 'spotslots', venueName = '', customerId = null, nowIso = new Date().toISOString() } = {},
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
  const serviceId = str(exp.id)

  return {
    customerId: customerId || null,
    userId: customerId || null,
    barberId: venueId,
    barberName: venueName || str(exp.title) || 'Venue',
    serviceId,
    serviceIds: serviceId ? [serviceId] : [],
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
    spotSlotsTicketCode: str(b.ticketCode) || null,
    spotSlotsSource: str(b.source) || null,
    source: 'spotslots-webhook',
    createdAt: str(b.createdAt) || nowIso,
    updatedAt: nowIso,
  }
}
