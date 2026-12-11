/**
 * Pure validation, matching, merging, auth and rate-limit helpers for the
 * `primpy_upsertVenueListing` server-to-server Cloud Function.
 *
 * Kept free of Firebase imports so every rule can be unit-tested directly
 * with `node --test`.
 */
import { createHash, timingSafeEqual } from 'node:crypto'

export const MAX_BODY_BYTES = 10 * 1024 // 10 KB
export const RATE_LIMIT_MAX = 60
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000 // 1 hour

export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const TIME_RANGE_RE = /^([01]?\d|2[0-3]):([0-5]\d)\s*[-–]\s*([01]?\d|2[0-3]):([0-5]\d)$/

/** Shared social/directory hosts that cannot uniquely identify one venue. */
const SHARED_DOMAINS = new Set([
  'instagram.com',
  'facebook.com',
  'fb.com',
  'tiktok.com',
  'linktr.ee',
  'treatwell.co.uk',
  'treatwell.com',
  'fresha.com',
  'booksy.com',
  'vagaro.com',
  'mindbodyonline.com',
  'google.com',
  'google.co.uk',
  'yelp.com',
  'yelp.co.uk',
  'x.com',
  'twitter.com',
])

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest()

/** Constant-time API key check (hashes both sides so key length is not leaked). */
export function verifyApiKey(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  const a = provided.trim()
  const b = expected.trim()
  if (!a || !b || b === 'none') return false
  return timingSafeEqual(sha256(a), sha256(b))
}

/** True when Content-Type media type is application/json (ignoring charset etc.). */
export function isJsonContentType(header) {
  if (typeof header !== 'string') return false
  const mediaType = header.split(';')[0].trim().toLowerCase()
  return mediaType === 'application/json'
}

/** True when the HTTP request body exceeds maxBytes (default 10 KB). */
export function bodyExceedsLimit(req, maxBytes = MAX_BODY_BYTES) {
  const lenHeader = req?.headers?.['content-length']
  if (lenHeader !== undefined) {
    const n = Number(lenHeader)
    if (Number.isFinite(n) && n > maxBytes) return true
  }
  if (req?.rawBody !== undefined) {
    const bytes = Buffer.isBuffer(req.rawBody)
      ? req.rawBody.length
      : Buffer.byteLength(String(req.rawBody), 'utf8')
    return bytes > maxBytes
  }
  if (req?.body !== undefined) {
    const serialized = typeof req.body === 'string' ? req.body : JSON.stringify(req.body)
    return Buffer.byteLength(serialized, 'utf8') > maxBytes
  }
  return false
}

/** Normalised name+postcode key for duplicate detection, or null if either is empty. */
export function nameKey(name, postcode) {
  if (typeof name !== 'string' || typeof postcode !== 'string') return null
  const normName = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  const normPostcode = postcode.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!normName || !normPostcode) return null
  return `${normName}|${normPostcode}`
}

/** Normalised website domain (lowercase, without leading www.), or null for shared/invalid hosts. */
export function websiteDomain(website) {
  if (typeof website !== 'string' || !website.trim()) return null
  let parsed
  try {
    parsed = new URL(website.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  if (!host || !host.includes('.')) return null
  if (SHARED_DOMAINS.has(host)) return null
  for (const shared of SHARED_DOMAINS) {
    if (host.endsWith(`.${shared}`)) return null
  }
  return host
}

function cleanStr(v, maxLen) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (s.length > maxLen) return null
  return s
}

function isValidHttpUrl(v) {
  if (typeof v !== 'string') return false
  const s = v.trim()
  if (!s || s.length > 2000) return false
  try {
    const u = new URL(s)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.')
  } catch {
    return false
  }
}

/** Parse minutes number or strings like "45 min", "1 hr 30 min", "1.5 hours" -> integer minutes (1..1440). */
export function parseDurationMinutes(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0 || v > 1440) return null
    return Math.round(v)
  }
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  if (!s) return null
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10)
    return n > 0 && n <= 1440 ? n : null
  }
  const hr = s.match(/(\d+(?:\.\d+)?)\s*(?:hr|hrs|hour|hours)\b/)
  const min = s.match(/(\d+)\s*(?:min|mins|minute|minutes)\b/)
  if (!hr && !min) return null
  const total = (hr ? Math.round(parseFloat(hr[1]) * 60) : 0) + (min ? parseInt(min[1], 10) : 0)
  return total > 0 && total <= 1440 ? total : null
}

/** Parse number or currency string like "£45", "45.50" -> non-negative number (max 2 decimal places). */
export function parsePriceAmount(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0 || v > 100000) return null
    return Math.round(v * 100) / 100
  }
  if (typeof v !== 'string') return null
  const s = v.trim().replace(/^£\s*/, '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null
  const n = parseFloat(s)
  return Number.isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) / 100 : null
}

function parseOpeningDay(v) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (s.toLowerCase() === 'closed') return 'closed'
  const m = s.match(TIME_RANGE_RE)
  if (!m) return null
  const sh = parseInt(m[1], 10)
  const sm = parseInt(m[2], 10)
  const eh = parseInt(m[3], 10)
  const em = parseInt(m[4], 10)
  if (sh * 60 + sm >= eh * 60 + em) return null
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(sh)}:${pad(sm)}-${pad(eh)}:${pad(em)}`
}

/**
 * Validate and normalise the POST body into a clean value.
 * Returns { ok: true, value } or { ok: false, errors: { [field]: message } }.
 */
export function validateListingInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: { _body: 'Request body must be a JSON object.' } }
  }

  const errors = {}
  const out = {}

  // status: "listed" (default) | "unlisted" | "preview"
  if (raw.status === undefined || raw.status === null || raw.status === '') {
    out.status = 'listed'
  } else if (raw.status === 'listed' || raw.status === 'unlisted' || raw.status === 'preview') {
    out.status = raw.status
  } else {
    errors.status = 'Status must be "listed", "unlisted", or "preview".'
  }
  const unlisting = out.status === 'unlisted'

  // Required string fields (relaxed for unlisting when matching by website or name+postcode)
  const reqStr = (field, label, maxLen, required) => {
    const val = raw[field]
    if (val === undefined || val === null || val === '') {
      if (required) errors[field] = `${label} is required.`
      return undefined
    }
    const s = cleanStr(val, maxLen)
    if (s === null || !s) {
      errors[field] = `${label} must be a non-empty string (max ${maxLen} characters).`
      return undefined
    }
    return s
  }

  out.name = reqStr('name', 'Shop name', 200, !unlisting)
  out.addressLine1 = reqStr('addressLine1', 'Address line 1', 200, !unlisting)
  out.city = reqStr('city', 'City', 100, !unlisting)

  const rawPostcode = reqStr('postcode', 'Postcode', 20, !unlisting)
  if (rawPostcode !== undefined) {
    out.postcode = rawPostcode.toUpperCase().replace(/\s+/g, ' ')
  }

  // email
  if (raw.email === undefined || raw.email === null || raw.email === '') {
    if (!unlisting) errors.email = 'Email is required.'
  } else if (typeof raw.email !== 'string' || raw.email.trim().length > 254 || !EMAIL_RE.test(raw.email.trim())) {
    errors.email = 'Email must be a valid email address.'
  } else {
    out.email = raw.email.trim().toLowerCase()
  }

  // Optional strings
  const optStr = (field, label, maxLen) => {
    const val = raw[field]
    if (val === undefined || val === null || val === '') return undefined
    const s = cleanStr(val, maxLen)
    if (s === null) {
      errors[field] = `${label} must be a string (max ${maxLen} characters).`
      return undefined
    }
    return s || undefined
  }

  out.phone = optStr('phone', 'Phone', 40)
  out.bio = optStr('bio', 'Bio', 2000)
  out.region = optStr('region', 'Region', 100)
  out.area = optStr('area', 'Area', 100)
  out.source = optStr('source', 'Source', 100)
  out.spotSlotsCompanyId = optStr('spotSlotsCompanyId', 'Spot Slots company ID', 120)
  out.spotSlotsTourId = optStr('spotSlotsTourId', 'Spot Slots tour ID', 120)

  // website
  if (raw.website !== undefined && raw.website !== null && raw.website !== '') {
    if (!isValidHttpUrl(raw.website)) {
      errors.website = 'Website must be a valid http(s) URL.'
    } else {
      out.website = raw.website.trim()
    }
  }

  // For unlisting, require at least (name + postcode) or website so we can match a doc
  if (unlisting && !(out.name && out.postcode) && !out.website) {
    errors.name = errors.name || 'Provide name and postcode, or website, to identify the venue to unlist.'
  }

  // treatments
  if (raw.treatments !== undefined && raw.treatments !== null) {
    if (!Array.isArray(raw.treatments)) {
      errors.treatments = 'Treatments must be an array.'
    } else if (raw.treatments.length > 100) {
      errors.treatments = 'Treatments may contain at most 100 items.'
    } else {
      const list = []
      raw.treatments.forEach((item, idx) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          errors[`treatments[${idx}]`] = 'Each treatment must be an object.'
          return
        }
        const tName = cleanStr(item.name, 120)
        if (!tName) errors[`treatments[${idx}].name`] = 'Treatment name is required (max 120 characters).'
        const duration = parseDurationMinutes(item.duration)
        if (duration === null) {
          errors[`treatments[${idx}].duration`] = 'Duration must be minutes (1-1440) or e.g. "1 hr 30 min".'
        }
        const price = parsePriceAmount(item.price)
        if (price === null) {
          errors[`treatments[${idx}].price`] = 'Price must be a non-negative number or e.g. "£45".'
        }
        let description
        if (item.description !== undefined && item.description !== null && item.description !== '') {
          const d = cleanStr(item.description, 500)
          if (d === null) errors[`treatments[${idx}].description`] = 'Description max 500 characters.'
          else description = d
        }
        let category
        if (item.category !== undefined && item.category !== null && item.category !== '') {
          const c = cleanStr(item.category, 60)
          if (c === null) errors[`treatments[${idx}].category`] = 'Category max 60 characters.'
          else category = c
        }
        if (tName && duration !== null && price !== null) {
          list.push({
            name: tName,
            duration,
            price,
            ...(description ? { description } : {}),
            ...(category ? { category } : {}),
          })
        }
      })
      if (list.length > 0 || raw.treatments.length === 0) out.treatments = list
    }
  }

  // openingHours
  if (raw.openingHours !== undefined && raw.openingHours !== null) {
    if (typeof raw.openingHours !== 'object' || Array.isArray(raw.openingHours)) {
      errors.openingHours = 'Opening hours must be an object keyed by day (monday..sunday).'
    } else {
      const hours = {}
      for (const [k, v] of Object.entries(raw.openingHours)) {
        const day = k.toLowerCase()
        if (!DAYS.includes(day)) {
          errors[`openingHours.${k}`] = `Unknown day "${k}". Expected monday..sunday.`
          continue
        }
        if (v === undefined || v === null || v === '') continue
        const parsed = parseOpeningDay(v)
        if (!parsed) {
          errors[`openingHours.${day}`] = 'Use "HH:MM-HH:MM" (24h, start before end) or "closed".'
        } else {
          hours[day] = parsed
        }
      }
      if (Object.keys(hours).length > 0) out.openingHours = hours
    }
  }

  // photos (array of URLs, max 7)
  if (raw.photos !== undefined && raw.photos !== null) {
    if (!Array.isArray(raw.photos)) {
      errors.photos = 'Photos must be an array of URLs.'
    } else if (raw.photos.length > 7) {
      errors.photos = 'At most 7 photos are allowed.'
    } else {
      const urls = []
      raw.photos.forEach((p, idx) => {
        if (!isValidHttpUrl(p)) {
          errors[`photos[${idx}]`] = 'Each photo must be a valid http(s) URL.'
        } else {
          const u = p.trim()
          if (!urls.includes(u)) urls.push(u)
        }
      })
      if (urls.length > 0) out.photos = urls
    }
  }

  // depositPercent (0..100)
  if (raw.depositPercent !== undefined && raw.depositPercent !== null && raw.depositPercent !== '') {
    if (typeof raw.depositPercent !== 'number' || !Number.isFinite(raw.depositPercent) || raw.depositPercent < 0 || raw.depositPercent > 100) {
      errors.depositPercent = 'Deposit percent must be a number between 0 and 100.'
    } else {
      out.depositPercent = Math.round(raw.depositPercent * 100) / 100
    }
  }

  // latitude / longitude (must be provided together)
  const hasLat = raw.latitude !== undefined && raw.latitude !== null && raw.latitude !== ''
  const hasLng = raw.longitude !== undefined && raw.longitude !== null && raw.longitude !== ''
  if (hasLat || hasLng) {
    if (!hasLat || !hasLng) {
      errors.coordinate = 'Both latitude and longitude must be provided together.'
    } else {
      const latOk = typeof raw.latitude === 'number' && Number.isFinite(raw.latitude) && raw.latitude >= -90 && raw.latitude <= 90
      const lngOk = typeof raw.longitude === 'number' && Number.isFinite(raw.longitude) && raw.longitude >= -180 && raw.longitude <= 180
      if (!latOk) errors.latitude = 'Latitude must be a number between -90 and 90.'
      if (!lngOk) errors.longitude = 'Longitude must be a number between -180 and 180.'
      if (latOk && lngOk) {
        out.latitude = raw.latitude
        out.longitude = raw.longitude
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  out.nameKey = nameKey(out.name, out.postcode)
  out.websiteDomain = websiteDomain(out.website)
  return { ok: true, value: out }
}

/**
 * Union existing `barberServices` with incoming treatments by normalised name.
 * Preserves existing IDs and non-empty fields; assigns `svc-N` to newly added treatments.
 */
export function mergeTreatments(existingServices, incomingTreatments) {
  const existing = Array.isArray(existingServices) ? existingServices.filter((s) => s && typeof s === 'object') : []
  if (!Array.isArray(incomingTreatments) || incomingTreatments.length === 0) {
    return existing.map((s) => ({ ...s }))
  }

  let nextIdx = existing.length
  for (const s of existing) {
    const m = typeof s.id === 'string' ? s.id.match(/^svc-(\d+)$/) : null
    if (m) nextIdx = Math.max(nextIdx, parseInt(m[1], 10) + 1)
  }

  const result = existing.map((s) => ({ ...s }))
  const byName = new Map()
  result.forEach((s, i) => {
    if (typeof s.name === 'string' && s.name.trim()) {
      byName.set(s.name.trim().toLowerCase(), i)
    }
  })

  for (const t of incomingTreatments) {
    const key = t.name.trim().toLowerCase()
    const idx = byName.get(key)
    if (idx !== undefined) {
      const prev = result[idx]
      result[idx] = {
        ...prev,
        id: (typeof prev.id === 'string' && prev.id.trim()) || `svc-${idx}`,
        name: t.name,
        duration: t.duration,
        price: t.price,
        ...(prev.spotExperienceId ? { spotExperienceId: prev.spotExperienceId } : {}),
        ...(t.description ? { description: t.description } : {}),
        ...(t.category ? { category: t.category } : {}),
      }
    } else {
      const id = `svc-${nextIdx++}`
      const entry = {
        id,
        name: t.name,
        duration: t.duration,
        price: t.price,
        ...(t.description ? { description: t.description } : {}),
        ...(t.category ? { category: t.category } : {}),
      }
      byName.set(key, result.length)
      result.push(entry)
    }
  }

  return result
}

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Build a Firestore patch for `users/{id}` without ever blanking existing fields.
 * Returns { patch, changedFields, action: 'created' | 'updated' | 'unlisted' }.
 */
export function buildListingPatch(input, existing = null, nowIso = new Date().toISOString()) {
  const isNew = !existing
  const prev = existing || {}

  if (input.status === 'unlisted') {
    const patch = {
      listingStatus: 'unlisted',
      unlistedAt: nowIso,
      updatedAt: nowIso,
    }
    // Removing role 'barber' hides the venue from fetchVenues() immediately; never touch 'admin'.
    if (prev.role !== 'admin' && prev.role !== 'barber_unlisted') {
      patch.role = 'barber_unlisted'
    }
    if (input.source) patch.listingSource = input.source
    const changedFields = Object.keys(patch).filter((k) => !sameValue(prev[k], patch[k]))
    return { patch, changedFields, action: 'unlisted' }
  }

  const isPreview = input.status === 'preview'
  const candidate = {}
  if (prev.role !== 'admin') candidate.role = isPreview ? 'barber_preview' : 'barber'
  candidate.listingStatus = isPreview ? 'preview' : 'listed'
  if (isPreview) candidate.claimed = false

  const setIfNonEmpty = (key, val) => {
    if (val !== undefined && val !== null && val !== '') candidate[key] = val
  }

  setIfNonEmpty('shopName', input.name)
  setIfNonEmpty('displayName', input.name)
  setIfNonEmpty('contactEmail', input.email)
  setIfNonEmpty('email', input.email)
  setIfNonEmpty('phone', input.phone)
  setIfNonEmpty('website', input.website)
  setIfNonEmpty('bio', input.bio)
  setIfNonEmpty('barberAddressLine1', input.addressLine1)
  setIfNonEmpty('barberAddressCity', input.city)
  setIfNonEmpty('barberAddressRegion', input.region)
  setIfNonEmpty('postcode', input.postcode)
  setIfNonEmpty('area', input.area)
  setIfNonEmpty('nameKey', input.nameKey)
  setIfNonEmpty('websiteDomain', input.websiteDomain)
  setIfNonEmpty('listingSource', input.source)
  setIfNonEmpty('spotSlotsCompanyId', input.spotSlotsCompanyId)
  setIfNonEmpty('spotSlotsTourId', input.spotSlotsTourId)

  if (input.depositPercent !== undefined) {
    candidate.depositPercent = input.depositPercent
  }

  if (input.latitude !== undefined && input.longitude !== undefined) {
    candidate.coordinate = { latitude: input.latitude, longitude: input.longitude }
    // Also populate barberLat/barberLng so src/services/venues.ts renders the map pin immediately.
    candidate.barberLat = input.latitude
    candidate.barberLng = input.longitude
  }

  if (input.openingHours && Object.keys(input.openingHours).length > 0) {
    const prevHours = prev.openingHours && typeof prev.openingHours === 'object' && !Array.isArray(prev.openingHours)
      ? prev.openingHours
      : {}
    candidate.openingHours = { ...prevHours, ...input.openingHours }
  }

  if (input.photos && input.photos.length > 0) {
    const prevPhotos = Array.isArray(prev.photos) ? prev.photos.filter((p) => typeof p === 'string' && p.trim()) : []
    candidate.photos = Array.from(new Set([...prevPhotos, ...input.photos])).slice(0, 7)
  }

  if (input.treatments && input.treatments.length > 0) {
    candidate.barberServices = mergeTreatments(prev.barberServices, input.treatments)
  }

  const patch = {}
  const changedFields = []
  for (const [k, v] of Object.entries(candidate)) {
    if (isNew || !sameValue(prev[k], v)) {
      patch[k] = v
      changedFields.push(k)
    }
  }

  if (isNew) {
    patch.createdAt = nowIso
    patch.listingCreatedVia = 'primpy_upsertVenueListing'
  }
  patch.updatedAt = nowIso

  return { patch, changedFields, action: isNew ? 'created' : 'updated' }
}

/**
 * Fixed-window hourly rate-limit evaluator (pure so it can be unit-tested).
 * State shape: { windowStartMs: number, count: number } | null.
 */
export function evaluateRateLimit(state, nowMs, { limit = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW_MS } = {}) {
  const valid = state && typeof state.windowStartMs === 'number' && typeof state.count === 'number'
  if (!valid || nowMs - state.windowStartMs >= windowMs) {
    return { allowed: true, retryAfterSec: 0, nextState: { windowStartMs: nowMs, count: 1 } }
  }
  if (state.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((state.windowStartMs + windowMs - nowMs) / 1000))
    return { allowed: false, retryAfterSec, nextState: state }
  }
  return {
    allowed: true,
    retryAfterSec: 0,
    nextState: { windowStartMs: state.windowStartMs, count: state.count + 1 },
  }
}
