/**
 * Server-side sync helper from Primpy services -> Spot Slots Experiences (Model A).
 *
 * Uses Spot Slots API:
 *   POST  /v1/experiences                 (idempotent via externalRef; carries the venue's payeeRef)
 *   PATCH /v1/experiences/{id}            ({ bookingEnabled: true|false })
 *   PUT   /v1/payees/{ref}                (the venue as a Spot Slots payee: name, email, share)
 *   GET   /v1/payees/{ref}                (its Stripe status and what it is owed / was paid)
 *   POST  /v1/payees/{ref}/onboarding     (Stripe-hosted payout setup link)
 *   POST  /v1/payees/{ref}/dashboard      (Stripe Express dashboard link)
 *
 * Money route: customers pay by card on Spot Slots' platform. Each booking's
 * company share is split there: VENUE_SHARE_PERCENT to the venue (paid by
 * Spot Slots once the venue has set up Stripe payouts and a Primpy admin
 * presses Pay in the Spot Slots console), the rest to Primpy.
 *
 * Pure module with injectable `fetchImpl` so payload shapes, externalRef stability,
 * and error handling can be unit-tested without network or Firebase imports.
 */

export const SPOTSLOTS_API_BASE = 'https://europe-west1-marketinglabstudio-61305.cloudfunctions.net/api'

const DAY_TO_WEEKDAY = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5, 6]
const DEFAULT_TIMES = [
  '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00',
  '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00',
  '16:30', '17:00', '17:30', '18:00',
]

export class SpotSlotsApiError extends Error {
  constructor(message, { status = 500, code = 'SPOTSLOTS_ERROR', spotExperienceId = null, details = null } = {}) {
    super(message)
    this.name = 'SpotSlotsApiError'
    this.status = status
    this.code = code
    this.spotExperienceId = spotExperienceId
    this.details = details
  }
}

/** Spot Slots accepts externalRef values of 1-60 letters, digits, ".", "_" or "-". */
export const EXTERNAL_REF_RE = /^[A-Za-z0-9._-]{1,60}$/

/**
 * Stable, deterministic externalRef for idempotent Spot Slots experience upserts:
 * `primpy-<businessId>-<serviceId>`. A Firebase uid (28) plus a Treatments-page
 * id (`svc-<13-digit ms>`, 17) gives 53 characters, inside Spot Slots' 60.
 * Throws a SpotSlotsApiError if the ref can't fit, so the sync reports it.
 */
export function serviceExternalRef(businessId, serviceId) {
  const biz = String(businessId ?? '').trim()
  const svc = String(serviceId ?? '').trim()
  if (!biz || !svc) throw new Error('businessId and serviceId are required for externalRef')
  const ref = `primpy-${biz}-${svc}`
  if (biz.includes('-') || !EXTERNAL_REF_RE.test(ref)) {
    throw new SpotSlotsApiError(
      `Can't build a Spot Slots reference for service "${svc}": it must be at most 60 letters, digits, ".", "_" or "-" (got ${ref.length}).`,
      { status: 400, code: 'INVALID_EXTERNAL_REF' },
    )
  }
  return ref
}

/**
 * Parse an externalRef back into { businessId, serviceId } or null. Reads the
 * current `primpy-<businessId>-<serviceId>` form and the original
 * `primpy-biz-<businessId>-svc-<serviceId>` form.
 */
export function parseExternalRef(externalRef) {
  if (typeof externalRef !== 'string') return null
  const ref = externalRef.trim()
  const m = ref.match(/^primpy-biz-(.+?)-svc-(.+)$/) || ref.match(/^primpy-([^-]+)-(.+)$/)
  if (!m) return null
  return { businessId: m[1], serviceId: m[2] }
}

/**
 * Share of Primpy's Spot Slots payout (what's left after Spot's fee) that goes to the venue.
 *
 * NOT YET ON THE PRIMPY FEE POLICY (feePolicy.js). Spot Slots applies one sharePercent per payee
 * to every booking, so it can't express "15% capped at £9 on a new client's first booking, 0% on
 * repeats". Until Spot Slots takes a per-booking share (or Primpy pays venues itself, see
 * payments.js), card bookings taken through Spot Slots still pay the venue 85%.
 */
export const VENUE_SHARE_PERCENT = 85

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Spot Slots payee ref for a venue: `primpy-<businessId>` (a Firebase uid fits well inside 60). */
export function venuePayeeRef(businessId) {
  const biz = String(businessId ?? '').trim()
  const ref = `primpy-${biz}`
  if (!biz || biz.includes('-') || !EXTERNAL_REF_RE.test(ref)) {
    throw new SpotSlotsApiError(`Can't build a Spot Slots payee reference for venue "${biz}".`, {
      status: 400,
      code: 'INVALID_PAYEE_REF',
    })
  }
  return ref
}

/** `PUT /v1/payees/{ref}` body for a venue. `email` should come from Firebase Auth, not the profile. */
export function buildPayeePayload(business, { email = null, sharePercent = VENUE_SHARE_PERCENT } = {}) {
  let name = String(business?.shopName || business?.name || business?.displayName || '').trim().slice(0, 120)
  if (name.length < 2) name = 'Primpy venue'
  const mail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  return {
    name,
    sharePercent,
    ...(mail && EMAIL_RE.test(mail) ? { email: mail } : {}),
  }
}

/**
 * Pure: what the venue's Payouts tab shows, from a Spot Slots payee. No
 * Stripe ids or email. `waitingCents` = taken place but not paid out yet
 * plus still to happen.
 */
export function venuePayoutView(payee) {
  if (!payee || typeof payee !== 'object') return null
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0)
  return {
    testMode: payee.testMode === true,
    connected: payee.connected === true,
    ready: payee.ready === true,
    detailsSubmitted: payee.detailsSubmitted === true,
    requirementsDue: n(payee.requirementsDue),
    sharePercent: typeof payee.sharePercent === 'number' ? payee.sharePercent : VENUE_SHARE_PERCENT,
    currency: typeof payee.currency === 'string' && payee.currency ? payee.currency.toLowerCase() : 'gbp',
    readyCents: n(payee.readyCents),
    readyCount: n(payee.readyCount),
    upcomingCents: n(payee.upcomingCents),
    upcomingCount: n(payee.upcomingCount),
    waitingCents: n(payee.readyCents) + n(payee.upcomingCents),
    paidCents: n(payee.paidCents),
    lastPaidAt: typeof payee.lastPaidAt === 'string' ? payee.lastPaidAt : null,
  }
}

function parsePriceCents(service) {
  if (typeof service.priceCents === 'number' && Number.isFinite(service.priceCents)) {
    return Math.max(0, Math.round(service.priceCents))
  }
  const raw = service.price
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw * 100))
  }
  const s = String(raw ?? '').replace(/[^0-9.]/g, '')
  const n = parseFloat(s)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0
}

function parseDurationMinutes(service) {
  const raw = service.durationMinutes ?? service.duration
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw)
  const s = String(raw ?? '').toLowerCase()
  const hr = s.match(/([\d.]+)\s*(hr|hour)/)
  const min = s.match(/([\d.]+)\s*(min)/)
  if (hr) return Math.round(parseFloat(hr[1]) * 60) + (min ? parseInt(min[1], 10) : 0)
  if (min) return parseInt(min[1], 10)
  const n = parseInt(s.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) && n > 0 ? n : 30
}

/** Expand "10:00-18:00" into 30-min start times ["10:00", "10:30", ..., "17:30"]. */
function slotsForRange(rangeStr, durationMin) {
  const m = String(rangeStr || '').match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/)
  if (!m) return []
  const start = parseInt(m[1], 10) * 60 + parseInt(m[2], 10)
  const end = parseInt(m[3], 10) * 60 + parseInt(m[4], 10)
  const step = 30
  const lastStart = end - Math.max(step, Math.min(durationMin, 240))
  const out = []
  for (let t = start; t <= lastStart; t += step) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0')
    const mm = String(t % 60).padStart(2, '0')
    out.push(`${hh}:${mm}`)
  }
  return out
}

function buildAvailability(business, service, durationMinutes) {
  const capacity = typeof service.capacity === 'number' && service.capacity > 0 ? Math.round(service.capacity) : 1
  const cutoffHours = typeof service.cutoffHours === 'number' && service.cutoffHours >= 0 ? service.cutoffHours : 2

  let rules = []
  if (Array.isArray(service.availabilityRules) && service.availabilityRules.length > 0) {
    rules = service.availabilityRules
  } else if (business.openingHours && typeof business.openingHours === 'object') {
    const byKey = new Map()
    for (const [dayName, range] of Object.entries(business.openingHours)) {
      const wd = DAY_TO_WEEKDAY[dayName.toLowerCase()]
      if (wd === undefined || !range || String(range).toLowerCase() === 'closed') continue
      const times = slotsForRange(range, durationMinutes)
      if (!times.length) continue
      const key = times.join(',')
      if (!byKey.has(key)) byKey.set(key, { weekdays: [], times, capacity })
      byKey.get(key).weekdays.push(wd)
    }
    rules = Array.from(byKey.values())
  }

  if (rules.length === 0) {
    rules = [{ weekdays: DEFAULT_WEEKDAYS, times: DEFAULT_TIMES, capacity }]
  }

  const staffId = typeof service.staffId === 'string' && service.staffId.trim() ? service.staffId.trim() : null
  return {
    rules,
    cutoffHours,
    ...(staffId ? { resource: `biz-${business.id}-staff-${staffId}` } : {}),
  }
}

/**
 * Build the Spot Slots `POST /v1/experiences` payload for a Primpy business + service.
 */
export function buildExperiencePayload(business, service, { payeeRef = null } = {}) {
  const bizId = String(business?.id ?? '').trim()
  const svcId = String(service?.id ?? '').trim()
  const bizName = String(business?.name || business?.shopName || business?.displayName || 'Venue').trim()
  const svcTitle = String(service?.title || service?.name || '').trim()
  if (!bizId) throw new SpotSlotsApiError('Business id is required.', { status: 400, code: 'INVALID_BUSINESS' })
  if (!svcId || !svcTitle) throw new SpotSlotsApiError('Service id and title are required.', { status: 400, code: 'INVALID_SERVICE' })

  const durationMinutes = parseDurationMinutes(service)
  const priceCents = parsePriceCents(service)
  const capacity = typeof service.capacity === 'number' && service.capacity > 0 ? Math.round(service.capacity) : 1
  const meetingPoint =
    String(
      business.address ||
        [business.barberAddressLine1, business.barberAddressCity, business.barberAddressRegion, business.postcode]
          .filter(Boolean)
          .join(', ') ||
        '',
    ).trim() || undefined

  const summary = String(service.summary || service.description || `${svcTitle} at ${bizName}`).trim()

  return {
    externalRef: serviceExternalRef(bizId, svcId),
    title: `${bizName} — ${svcTitle}`,
    summary,
    ...(meetingPoint ? { meetingPoint } : {}),
    durationMinutes,
    capacity,
    availability: buildAvailability(business, service, durationMinutes),
    bookingSettings: {
      customerTypes: [
        {
          label: svcTitle,
          priceCents,
        },
      ],
    },
    // The venue is paid its share of each booking by Spot Slots (see VENUE_SHARE_PERCENT).
    ...(payeeRef ? { payeeRef } : {}),
  }
}

async function spotRequest(path, { method, body, apiKey, fetchImpl, apiBase, payoutHint = true }) {
  const res = await fetchImpl(`${apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }

  if (!res.ok) {
    const errObj = data?.error && typeof data.error === 'object' ? data.error : null
    const rawMsg = errObj?.message || (typeof data?.error === 'string' ? data.error : '') || `Spot Slots API error (${res.status})`
    const rawCode = errObj?.code || `HTTP_${res.status}`
    // Experience calls: a payout/Stripe error means Primpy's own Spot Slots account isn't set up.
    const payoutsMissing = payoutHint && /payout|stripe/i.test(`${rawCode} ${rawMsg}`)
    throw new SpotSlotsApiError(
      payoutsMissing
        ? 'Spot Slots payouts are not enabled yet on Primpy’s Spot Slots account. Finish Stripe payout setup in Spot Slots before publishing.'
        : rawMsg,
      {
        status: res.status,
        code: payoutsMissing ? 'PAYOUTS_NOT_ENABLED' : rawCode,
        details: data,
      },
    )
  }

  return data
}

/**
 * Sync a Primpy business service to Spot Slots (create/update experience + set bookingEnabled).
 *
 * Returns { spotExperienceId, bookingEnabled, externalRef }.
 * If `PATCH bookingEnabled` fails (e.g. payouts not enabled yet), throws SpotSlotsApiError
 * with `err.spotExperienceId` populated so the caller can still save the draft experience id.
 */
function requireKey(apiKey) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key || key === 'none') {
    throw new SpotSlotsApiError('SPOTSLOTS_API_KEY is not configured.', {
      status: 503,
      code: 'SPOTSLOTS_NOT_CONFIGURED',
    })
  }
  return key
}

export async function syncServiceToSpotSlots(
  business,
  service,
  { apiKey, payeeRef = null, fetchImpl = fetch, apiBase = SPOTSLOTS_API_BASE } = {},
) {
  const key = requireKey(apiKey)

  const payload = buildExperiencePayload(business, service, { payeeRef })
  const created = await spotRequest('/v1/experiences', {
    method: 'POST',
    body: payload,
    apiKey: key,
    fetchImpl,
    apiBase,
  })

  const spotExperienceId = created?.id || created?.experience?.id
  if (!spotExperienceId || typeof spotExperienceId !== 'string') {
    throw new SpotSlotsApiError('Spot Slots did not return an experience id.', {
      status: 502,
      code: 'MISSING_EXPERIENCE_ID',
      details: created,
    })
  }

  const bookingEnabled = service.active !== false && service.published !== false && service.paused !== true
  try {
    await spotRequest(`/v1/experiences/${encodeURIComponent(spotExperienceId)}`, {
      method: 'PATCH',
      body: { bookingEnabled },
      apiKey: key,
      fetchImpl,
      apiBase,
    })
  } catch (err) {
    if (err instanceof SpotSlotsApiError) {
      err.spotExperienceId = spotExperienceId
    }
    throw err
  }

  return {
    spotExperienceId,
    bookingEnabled,
    externalRef: payload.externalRef,
  }
}

/**
 * Create or update the venue as a Spot Slots payee (idempotent PUT). Call
 * before syncing its treatments, so each experience can carry its payeeRef.
 * Returns { ref, payee }.
 */
export async function ensureVenuePayee(
  business,
  { apiKey, email = null, sharePercent = VENUE_SHARE_PERCENT, fetchImpl = fetch, apiBase = SPOTSLOTS_API_BASE } = {},
) {
  const key = requireKey(apiKey)
  const ref = venuePayeeRef(business?.id)
  const data = await spotRequest(`/v1/payees/${encodeURIComponent(ref)}`, {
    method: 'PUT',
    body: buildPayeePayload(business, { email, sharePercent }),
    apiKey: key,
    fetchImpl,
    apiBase,
    payoutHint: false,
  })
  return { ref, payee: data?.payee ?? null }
}

/** The venue's Spot Slots payee (Stripe status, amounts), or null if it isn't one yet. */
export async function getVenuePayee(businessId, { apiKey, fetchImpl = fetch, apiBase = SPOTSLOTS_API_BASE } = {}) {
  const key = requireKey(apiKey)
  const ref = venuePayeeRef(businessId)
  try {
    const data = await spotRequest(`/v1/payees/${encodeURIComponent(ref)}`, { method: 'GET', apiKey: key, fetchImpl, apiBase, payoutHint: false })
    return data?.payee ?? null
  } catch (err) {
    if (err instanceof SpotSlotsApiError && err.status === 404) return null
    throw err
  }
}

/**
 * A link for the venue to set up (or finish) Stripe payouts. Live: Stripe's
 * hosted onboarding, which returns to `returnUrl`. Spot Slots test mode: a
 * ready test account is made at once and the url is `returnUrl` itself.
 * Returns { url, testMode }.
 */
export async function startVenuePayeeOnboarding(
  businessId,
  { returnUrl, refreshUrl },
  { apiKey, fetchImpl = fetch, apiBase = SPOTSLOTS_API_BASE } = {},
) {
  const key = requireKey(apiKey)
  const ref = venuePayeeRef(businessId)
  const data = await spotRequest(`/v1/payees/${encodeURIComponent(ref)}/onboarding`, {
    method: 'POST',
    body: { returnUrl, refreshUrl },
    apiKey: key,
    fetchImpl,
    apiBase,
    payoutHint: false,
  })
  if (!data?.url || typeof data.url !== 'string') {
    throw new SpotSlotsApiError('Spot Slots did not return a payout setup link.', { status: 502, code: 'MISSING_ONBOARDING_URL', details: data })
  }
  return { url: data.url, testMode: data.testMode === true }
}

/** A one-time link to the venue's Stripe Express dashboard (null in Spot Slots test mode). */
export async function venuePayeeDashboard(businessId, { apiKey, fetchImpl = fetch, apiBase = SPOTSLOTS_API_BASE } = {}) {
  const key = requireKey(apiKey)
  const ref = venuePayeeRef(businessId)
  const data = await spotRequest(`/v1/payees/${encodeURIComponent(ref)}/dashboard`, {
    method: 'POST',
    body: {},
    apiKey: key,
    fetchImpl,
    apiBase,
    payoutHint: false,
  })
  return { url: typeof data?.url === 'string' ? data.url : null, testMode: data?.testMode === true }
}
