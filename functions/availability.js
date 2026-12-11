/**
 * Venue availability for the Primpy time picker.
 *
 * Customers can only read their own `appointments` (firestore.rules), so the
 * picker can't see who else is booked. This returns just the busy minute
 * ranges for one venue on one day — no names, ids or notes.
 */

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/
const FREE_STATUSES = new Set(['cancelled'])
const DEFAULT_MINUTES = 30

const toMin = (t) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

/** Validate the callable's input; throws an Error with a `code` on bad input. */
export function parseBusyRequest(data) {
  const venueId = typeof data?.venueId === 'string' ? data.venueId.trim() : ''
  const date = typeof data?.date === 'string' ? data.date : ''
  const ignoreId = typeof data?.ignoreId === 'string' && data.ignoreId ? data.ignoreId : null
  if (!venueId || venueId.length > 200 || venueId.includes('/')) throw Object.assign(new Error('venueId is required'), { code: 'invalid-argument' })
  if (!DATE_RE.test(date)) throw Object.assign(new Error('date must be YYYY-MM-DD'), { code: 'invalid-argument' })
  return { venueId, date, ignoreId }
}

/**
 * Busy [start, end) ranges in minutes from midnight, merged and sorted.
 * `docs` are { id, data } pairs; `ignoreId` drops the booking being rescheduled.
 * `blocked` are extra { start, end } ranges (closed hours / time off from venueBlockedRanges).
 */
export function busyRanges(docs, ignoreId = null, blocked = []) {
  const ranges = docs
    .filter(({ id, data }) => id !== ignoreId && data && !FREE_STATUSES.has(data.status) && typeof data.time === 'string' && TIME_RE.test(data.time))
    .map(({ data }) => {
      const start = toMin(data.time)
      const len = typeof data.duration === 'number' && data.duration > 0 && data.duration <= 1440 ? data.duration : DEFAULT_MINUTES
      return [start, start + len]
    })
    .concat(blocked.map((b) => [b.start, b.end]))
    .sort((a, b) => a[0] - b[0])
  const merged = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged.map(([start, end]) => ({ start, end }))
}

/* ---------- Opening hours & time off (VENUETOOLS) ----------
 * Venue docs (`users/{uid}`) may carry, both written by the venue from /business/hours:
 *   openingHours: { monday: 'HH:MM-HH:MM' | 'closed', … sunday }  (same shape as venueListingApi.js)
 *   timeOff: [{ start: 'YYYY-MM-DDTHH:MM', end: 'YYYY-MM-DDTHH:MM', reason? }]  (London local time)
 * A day missing from openingHours (or no openingHours at all) isn't restricted, so venues that
 * never set hours keep today's behaviour.
 */
export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const HOURS_RE = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/
const MAX_TIME_OFF = 200

/** Minutes [open, close) for a day value, 'closed', or null when unset / malformed. */
export function parseDayHours(v) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (s.toLowerCase() === 'closed') return 'closed'
  const m = s.match(HOURS_RE)
  if (!m) return null
  const open = Number(m[1]) * 60 + Number(m[2])
  const close = Number(m[3]) * 60 + Number(m[4])
  return open < close && close <= 1440 ? { open, close } : null
}

/** Minutes since midnight of `date` for a 'YYYY-MM-DDTHH:MM' stamp, clamped to [0, 1440]; null if malformed. */
function stampOnDay(stamp, date) {
  const m = typeof stamp === 'string' ? stamp.match(STAMP_RE) : null
  if (!m) return null
  const mins = Number(m[2]) * 60 + Number(m[3])
  if (m[1] < date) return 0
  if (m[1] > date) return 1440
  return Math.min(1440, mins)
}

/** Busy { start, end } ranges for `date` from the venue's opening hours and time off. */
export function venueBlockedRanges(venue, date) {
  if (!venue || typeof venue !== 'object' || !DATE_RE.test(date ?? '')) return []
  const out = []
  const hours = venue.openingHours
  if (hours && typeof hours === 'object' && !Array.isArray(hours)) {
    const day = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]
    const h = parseDayHours(hours[day])
    if (h === 'closed') out.push({ start: 0, end: 1440 })
    else if (h) {
      if (h.open > 0) out.push({ start: 0, end: h.open })
      if (h.close < 1440) out.push({ start: h.close, end: 1440 })
    }
  }
  const off = Array.isArray(venue.timeOff) ? venue.timeOff.slice(0, MAX_TIME_OFF) : []
  for (const t of off) {
    if (!t || typeof t !== 'object') continue
    const start = stampOnDay(t.start, date)
    const end = stampOnDay(t.end, date)
    if (start === null || end === null || start >= end) continue
    out.push({ start, end })
  }
  return out
}
