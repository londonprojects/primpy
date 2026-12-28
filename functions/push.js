/**
 * Push notifications (agent APP): booking reminders and last-minute slot offers via Firebase Cloud Messaging.
 * Pure helpers + an injected-`messaging` send helper, so it's all unit-testable (test/push.test.js).
 * index.js wires them into primpy_sendBookingReminders (every 15 min) and primpy_sendLastMinuteSlot (callable).
 *
 * Tokens: users/{uid}/private/push = { pushTokens: { [tokenId]: { token, platform: 'web'|'android'|'ios', updatedAt } },
 *         marketingPush?: true } — owner-only (the users doc itself is readable by any signed-in user), written by
 *         the web/native app (src/pwa/push.ts). marketingPush === true opts in to last-minute offers.
 * Sent flags: appointments/{id}.remindersSent = { day?: '<date>T<time>', hour?: '<date>T<time>' } — the value is
 *         the slot the reminder was for, so a rescheduled booking gets reminded again for its new time.
 */
import { LOYALTY } from './loyaltyConfig.js'
import { londonNow } from './booking.js'

const TZ = 'Europe/London'
const HOUR = 3600_000
const MIN = 60_000

export const REMINDER_KINDS = ['day', 'hour']
/** Statuses that never get a reminder. */
const INACTIVE = new Set(['cancelled', 'canceled', 'completed', 'no-show', 'noshow'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** Minutes London is ahead of UTC at instant `ms` (0 in winter, 60 in summer). */
function londonOffsetMin(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  )
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute)
  return Math.round((asUtc - Math.floor(ms / MIN) * MIN) / MIN)
}

/** Epoch ms of a London wall-clock date ('YYYY-MM-DD') + time ('HH:MM'), DST-aware. NaN if malformed. */
export function londonToEpoch(date, time) {
  if (typeof date !== 'string' || typeof time !== 'string' || !DATE_RE.test(date) || !TIME_RE.test(time)) return NaN
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  if (Number.isNaN(wall)) return NaN
  // Two passes settle the offset either side of a clock change.
  let guess = wall - londonOffsetMin(wall) * MIN
  guess = wall - londonOffsetMin(guess) * MIN
  return guess
}

/** London calendar dates to query for reminders: today, tomorrow and the day after (covers 24h + job delay). */
export function reminderQueryDates(now = new Date()) {
  const { date } = londonNow(now)
  const base = Date.parse(`${date}T12:00:00Z`)
  return [0, 1, 2].map((i) => new Date(base + i * 24 * HOUR).toISOString().slice(0, 10))
}

const toMs = (v) => {
  if (!v) return NaN
  if (typeof v === 'number') return v
  if (typeof v === 'string') return Date.parse(v)
  if (typeof v.toMillis === 'function') return v.toMillis()
  if (v instanceof Date) return v.getTime()
  return NaN
}

export const slotKey = (appt) => `${appt.date}T${appt.time}`

/**
 * Which reminders are due for one appointment at `now`.
 * - 'day':  lead time ≤ 24h and > 3h (so it never lands right next to the 2h one), unless it was booked less than 24h before the start (they've just booked).
 * - 'hour': lead time ≤ 2h and > 0, unless it was booked in the last 30 minutes.
 * Each is sent once per slot (remindersSent[kind] === slotKey means done).
 */
export function dueReminders(appt, now = Date.now()) {
  if (!appt || typeof appt !== 'object') return []
  // `appointments` is shared with other apps (Snip): only remind for Primpy's own bookings.
  if (!LOYALTY.eligibleSources.includes(appt.source)) return []
  if (INACTIVE.has(String(appt.status || '').toLowerCase())) return []
  if (!appt.customerId || typeof appt.customerId !== 'string') return []
  const start = londonToEpoch(appt.date, appt.time)
  if (Number.isNaN(start)) return []
  const t = now instanceof Date ? now.getTime() : now
  const lead = start - t
  if (lead <= 0) return []
  const created = toMs(appt.rescheduledAt) || toMs(appt.createdAt)
  const sent = appt.remindersSent && typeof appt.remindersSent === 'object' ? appt.remindersSent : {}
  const key = slotKey(appt)
  const due = []
  if (lead <= 24 * HOUR && lead > 3 * HOUR && sent.day !== key && !(start - created < 24 * HOUR)) due.push('day')
  if (lead <= 2 * HOUR && sent.hour !== key && !(t - created < 30 * MIN)) due.push('hour')
  return due
}

/** Notification text + in-app link for a reminder. */
export function reminderMessage(kind, id, appt, now = Date.now()) {
  const what = String(appt.serviceName || 'Your appointment').slice(0, 80)
  const where = String(appt.barberName || 'the venue').slice(0, 80)
  const link = `/booking/${id}`
  if (kind === 'hour') {
    return { title: `Coming up at ${appt.time}: ${what}`, body: `${where} — see you soon. Tap for directions or to manage your booking.`, link, tag: `appt-${id}` }
  }
  const today = londonNow(now instanceof Date ? now : new Date(now)).date === appt.date
  return { title: `${today ? 'Today' : 'Tomorrow'} at ${appt.time}: ${what}`, body: `At ${where}. Need to change it? Tap to manage your booking.`, link, tag: `appt-${id}` }
}

/** [{ id, token }] from a push doc's pushTokens map (ignores junk). */
export function collectTokens(userDoc) {
  const map = userDoc && typeof userDoc.pushTokens === 'object' && userDoc.pushTokens ? userDoc.pushTokens : {}
  const out = []
  const seen = new Set()
  for (const [id, v] of Object.entries(map)) {
    const token = v && typeof v.token === 'string' ? v.token : ''
    if (!token || token.length > 4096 || seen.has(token)) continue
    seen.add(token)
    out.push({ id, token })
  }
  return out.slice(0, 20)
}

const DEAD_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'])
export const isDeadTokenError = (err) => Boolean(err && DEAD_TOKEN_CODES.has(err.code))

/** FCM multicast message for every platform. `site` makes the absolute link web push needs. */
export function buildFcmMessage(tokens, { title, body, link, tag }, site) {
  const data = { link: link || '/', title, body, ...(tag ? { tag } : {}) }
  return {
    tokens,
    notification: { title, body },
    data,
    webpush: {
      notification: { icon: '/icons/icon-192.png', ...(tag ? { tag } : {}) },
      fcmOptions: { link: `${String(site).replace(/\/+$/, '')}${link || '/'}` },
    },
    android: { priority: 'high', notification: { color: '#0b7b73', ...(tag ? { tag } : {}) } },
    apns: { payload: { aps: { sound: 'default' } } },
  }
}

/**
 * Send to one user's devices. `messaging` is firebase-admin's Messaging (injected for tests).
 * Returns how many devices got it and the token ids FCM says are dead (caller deletes them).
 */
export async function sendToUser({ messaging, userDoc, message, site }) {
  const tokens = collectTokens(userDoc)
  if (!tokens.length) return { sent: 0, deadIds: [] }
  const res = await messaging.sendEachForMulticast(buildFcmMessage(tokens.map((t) => t.token), message, site))
  const deadIds = []
  res.responses.forEach((r, i) => {
    if (!r.success && isDeadTokenError(r.error)) deadIds.push(tokens[i].id)
  })
  return { sent: res.successCount, deadIds }
}

/* ---------- Last-minute slot offers (callable; no venue UI yet) ---------- */

export class PushRequestError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** Validates { venueId, date, time, treatmentName?, discountText? } from the callable. */
export function parseLastMinuteRequest(data, now = new Date()) {
  const d = data && typeof data === 'object' ? data : {}
  const venueId = typeof d.venueId === 'string' && d.venueId && !d.venueId.includes('/') && d.venueId.length <= 128 ? d.venueId : ''
  if (!venueId) throw new PushRequestError('invalid-argument', 'venueId missing.')
  const start = londonToEpoch(d.date, d.time)
  if (Number.isNaN(start)) throw new PushRequestError('invalid-argument', 'Give date as YYYY-MM-DD and time as HH:MM.')
  const lead = start - now.getTime()
  if (lead <= 0 || lead > 48 * HOUR) throw new PushRequestError('failed-precondition', 'Last-minute offers are for slots in the next 48 hours.')
  const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '')
  return { venueId, date: d.date, time: d.time, treatmentName: clip(d.treatmentName, 80), discountText: clip(d.discountText, 60) }
}

export function lastMinuteMessage(venue, req, now = new Date()) {
  const name = String(venue.shopName || venue.displayName || 'A venue').slice(0, 80)
  const today = londonNow(now).date === req.date
  const when = `${today ? 'today' : 'tomorrow'} at ${req.time}`
  const what = req.treatmentName ? `${req.treatmentName} ` : 'A slot '
  return {
    title: `${name}: last-minute slot ${when}`,
    body: `${what}just opened up${req.discountText ? ` — ${req.discountText}` : ''}. Tap to book before it’s gone.`,
    link: `/venue/${req.venueId}/book`,
    tag: `slot-${req.venueId}-${req.date}-${req.time}`,
  }
}

/** Who may send offers for a venue: the venue itself, or a Firebase custom-claim admin. */
export function canSendForVenue(auth, venueId, venueDoc) {
  if (!auth) return false
  if (auth.token?.admin === true) return true
  return auth.uid === venueId && ['barber', 'admin'].includes(venueDoc?.role)
}

/** Opted-in past customers: distinct customer ids, minus the venue itself. */
export function offerRecipients(appts, venueId, max = 500) {
  const ids = new Set()
  for (const a of appts) {
    const c = a && (a.customerId || a.userId)
    if (typeof c === 'string' && c && c !== venueId) ids.add(c)
    if (ids.size >= max) break
  }
  return [...ids]
}

export const OFFERS_PER_VENUE_PER_DAY = 3
export const offerLogId = (req) => `${req.venueId}_${req.date}_${req.time.replace(':', '')}`
