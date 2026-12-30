/**
 * Outreach previews: turn a CSV of salons (name, website, area, email) into one private, unpublished
 * preview each, with its own one-time claim link. Used by both the admin callable
 * (primpy_importOutreachPreviews in index.js) and scripts/outreach-previews.mjs.
 *
 * Where things live
 *   outreach_previews/{op_<hash>}  server-only (no client rule, so the rules' catch-all denies it).
 *     The id is derived from the salon's website domain (or name+area when it has no own website),
 *     so re-running a CSV can't create a second preview: the create() of the same id fails.
 *     Holds the prefill, the outreach email (lowercased), the SHA-256 of the claim token and its
 *     30-day expiry. The raw token only ever appears in the returned link / output CSV.
 *   users/{uid}  after a claim, the owner's own venue doc, as role 'barber' but listingStatus
 *     'unlisted' + publishState 'draft', which every public list/page already hides
 *     (src/utils/venueMove.ts isPublicVenue). Publishing flips it to 'listed'.
 *
 * Pure apart from the injected `store` / `prefill`, so the rules are unit-tested with fakes.
 */
import { createHash } from 'node:crypto'
import { generatePreviewToken, hashPreviewToken, toMillis, verifyPreviewToken } from './previewClaim.js'
import { nameKey, websiteDomain } from './venueListingApi.js'
import { safeFetchHtml } from './safeFetch.js'
import { extractVenueFromHtml } from './websitePrefill.js'

export const OUTREACH_COLLECTION = 'outreach_previews'
export const OUTREACH_TTL_DAYS = 30
export const OUTREACH_TTL_MS = OUTREACH_TTL_DAYS * 86_400_000
export const NUDGE_AFTER_MS = 2 * 86_400_000
export const MAX_IMPORT_ROWS = 200
export const OUTPUT_COLUMNS = ['name', 'email', 'preview_link', 'status']

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/* ---------- CSV ---------- */

/** RFC 4180-ish: quoted fields, "" escapes, commas/newlines inside quotes, CRLF, BOM. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

const HEADER_ALIASES = {
  name: ['name', 'salon name', 'salon', 'salon_name', 'business name', 'business', 'venue', 'venue name'],
  website: ['website', 'url', 'site', 'web', 'website url'],
  area: ['area', 'neighbourhood', 'neighborhood', 'location', 'city'],
  email: ['email', 'e-mail', 'email address', 'contact email'],
}

/**
 * CSV text -> [{ line, name, website, area, email }]. A header row is used when present
 * (any order, aliases above); otherwise columns are read as name, website, area, email.
 */
export function readOutreachCsv(text) {
  const rows = parseCsv(text)
  if (!rows.length) return []
  const head = rows[0].map((h) => h.trim().toLowerCase())
  const idx = {}
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    const i = head.findIndex((h) => aliases.includes(h))
    if (i >= 0) idx[key] = i
  }
  const hasHeader = idx.name !== undefined && idx.email !== undefined
  const cols = hasHeader ? idx : { name: 0, website: 1, area: 2, email: 3 }
  const body = hasHeader ? rows.slice(1) : rows
  return body.map((r, i) => ({
    line: i + (hasHeader ? 2 : 1),
    name: (r[cols.name] ?? '').trim(),
    website: cols.website === undefined ? '' : (r[cols.website] ?? '').trim(),
    area: cols.area === undefined ? '' : (r[cols.area] ?? '').trim(),
    email: (r[cols.email] ?? '').trim(),
  }))
}

/** One CSV cell; neutralises spreadsheet formulas (=, +, -, @) so opening the file can't run anything. */
export function csvCell(v) {
  let s = String(v ?? '')
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toOutputCsv(results) {
  const lines = [OUTPUT_COLUMNS.join(',')]
  for (const r of results) lines.push([r.name, r.email, r.preview_link, r.status].map(csvCell).join(','))
  return `${lines.join('\n')}\n`
}

/* ---------- Keys ---------- */

export function normText(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** "name|area" key used when a salon has no website of its own. */
export function nameAreaKey(name, area) {
  const n = normText(name)
  return n ? `${n}|${normText(area)}` : null
}

/**
 * Deterministic preview id. One per website domain (a salon's own site), else one per name+area.
 * Same input -> same id, so re-running a CSV can't create a duplicate.
 */
export function outreachPreviewId({ websiteDomain: domain, nameAreaKey: key }) {
  const basis = domain ? `d:${domain}` : `n:${key}`
  return `op_${createHash('sha256').update(basis, 'utf8').digest('hex').slice(0, 24)}`
}

export function isOutreachPreviewId(id) {
  return typeof id === 'string' && /^op_[0-9a-f]{24}$/.test(id)
}

/** Validate one CSV row. Returns { ok, value: { name, website, area, email, websiteDomain, nameAreaKey, id } } or { ok: false, error }. */
export function validateOutreachRow(row) {
  const name = String(row?.name ?? '').replace(/\s+/g, ' ').trim()
  const email = String(row?.email ?? '').trim().toLowerCase()
  const area = String(row?.area ?? '').replace(/\s+/g, ' ').trim()
  let website = String(row?.website ?? '').trim()
  if (!name || name.length > 200) return { ok: false, error: 'missing or too-long salon name' }
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return { ok: false, error: 'invalid email' }
  if (area.length > 100) return { ok: false, error: 'area too long' }
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`
  if (website) {
    try {
      const u = new URL(website)
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname.includes('.')) throw new Error('bad')
    } catch {
      return { ok: false, error: 'invalid website' }
    }
  }
  const domain = website ? websiteDomain(website) : null
  const key = nameAreaKey(name, area)
  return { ok: true, value: { name, email, area, website, websiteDomain: domain, nameAreaKey: key, id: outreachPreviewId({ websiteDomain: domain, nameAreaKey: key }) } }
}

/* ---------- Building the preview doc ---------- */

/** Prefill (from websitePrefill.extractVenueFromHtml) -> the venue fields we store. Unknown stays absent. */
export function prefillToVenueFields(prefill, row) {
  const p = prefill || {}
  const out = {
    shopName: p.name || row.name,
    ...(row.website ? { website: row.website } : {}),
    ...(row.area ? { area: row.area } : {}),
  }
  if (p.addressLine1) out.barberAddressLine1 = p.addressLine1
  if (p.city) out.barberAddressCity = p.city
  if (p.region) out.barberAddressRegion = p.region
  if (p.postcode) out.postcode = p.postcode
  if (p.phone) out.phone = p.phone
  if (p.openingHours && Object.keys(p.openingHours).length) out.openingHours = { ...p.openingHours }
  if (Array.isArray(p.treatments) && p.treatments.length) {
    out.barberServices = p.treatments.map((t, i) => ({
      id: `svc-${i}`,
      name: t.name,
      // null = not stated on the website. Never defaulted: the owner fills it in before publishing.
      price: typeof t.price === 'number' && t.price > 0 ? t.price : null,
      duration: typeof t.duration === 'number' && t.duration > 0 ? t.duration : null,
      ...(t.description ? { description: t.description } : {}),
    }))
  }
  return out
}

export function buildOutreachPreviewDoc(row, prefill, { tokenHash, nowMs, createdBy, batchId, prefillError = null, prefillFound = [] }) {
  const venue = prefillToVenueFields(prefill, row)
  return {
    status: 'preview',
    csvName: row.name,
    ...venue,
    websiteDomain: row.websiteDomain || null,
    nameAreaKey: row.nameAreaKey,
    nameKey: nameKey(venue.shopName, venue.postcode || '') || null,
    outreachEmail: row.email,
    claimTokenHash: tokenHash,
    claimExpiresAt: new Date(nowMs + OUTREACH_TTL_MS).toISOString(),
    prefillFound,
    prefillError,
    createdAt: new Date(nowMs).toISOString(),
    createdBy: createdBy || null,
    batchId: batchId || null,
    claimedBy: null,
    // No nudgeSentAt yet: the claim sets it to null, which is what the nudge job queries for.
  }
}

export function previewLink(siteUrl, id, token) {
  return `${String(siteUrl).replace(/\/+$/, '')}/preview/${id}?token=${encodeURIComponent(token)}`
}

/* ---------- Import ---------- */

/** Read a salon's own website (SSRF-guarded, see safeFetch.js) and extract what it states. */
export async function fetchWebsitePrefill(url) {
  const { html } = await safeFetchHtml(url)
  return extractVenueFromHtml(html)
}

/** Run `fn` over `items` with at most `limit` in flight. */
async function pool(items, limit, fn) {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      await fn(items[i], i)
    }
  })
  await Promise.all(workers)
}

/**
 * Run an import. `store` (see firestoreOutreachStore) and `prefill(url)` are injected.
 * Never updates an existing doc: every write is a create() of a new id, so existing listings,
 * previews and their tokens are never touched, and a rerun creates nothing new.
 * Returns { results: [{ name, email, preview_link, status, id? }], counts }.
 */
export async function runOutreachImport(rows, { store, prefill = null, apply = false, siteUrl, nowMs = Date.now(), createdBy = null, batchId = null, newToken = generatePreviewToken, concurrency = 6 }) {
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`At most ${MAX_IMPORT_ROWS} salons per import.`)
  const results = rows.map((raw) => ({ name: String(raw?.name ?? '').trim(), email: String(raw?.email ?? '').trim().toLowerCase(), preview_link: '', status: '' }))
  const todo = []
  const seen = new Set()

  // 1. Validate, drop repeats within the file, and skip anything already known (before fetching any website).
  for (let i = 0; i < rows.length; i++) {
    const v = validateOutreachRow(rows[i])
    if (!v.ok) {
      results[i].status = `error: ${v.error}`
      continue
    }
    const row = v.value
    results[i].id = row.id
    if (seen.has(row.id) || (row.nameAreaKey && seen.has(`n:${row.nameAreaKey}`))) {
      results[i].status = 'skipped: duplicate row in this CSV'
      continue
    }
    seen.add(row.id)
    if (row.nameAreaKey) seen.add(`n:${row.nameAreaKey}`)
    try {
      const known = await alreadyKnown(store, row, null)
      if (known) results[i].status = known
      else todo.push({ i, row })
    } catch (e) {
      results[i].status = `error: ${String(e?.message || e).slice(0, 120)}`
    }
  }

  // 2. Read the salons' own websites, a few at a time.
  await pool(todo, concurrency, async (item) => {
    if (!prefill || !item.row.website) return
    try {
      item.found = await prefill(item.row.website)
    } catch (e) {
      item.prefillError = String(e?.code || 'fetch-failed')
    }
  })

  // 3. Re-check with any postcode the website gave us, then create (never update).
  for (const { i, row, found = null, prefillError = null } of todo) {
    try {
      const postcode = found?.postcode || ''
      let byNameKey = null
      for (const nk of new Set([nameKey(row.name, postcode), nameKey(found?.name || '', postcode)].filter(Boolean))) {
        byNameKey = await alreadyKnown(store, row, nk)
        if (byNameKey) break
      }
      if (byNameKey) {
        results[i].status = byNameKey
        continue
      }
      if (!apply) {
        results[i].status = `would create (prefill: ${describePrefill(found, prefillError)})`
        continue
      }
      const token = newToken()
      const doc = buildOutreachPreviewDoc(row, found, {
        tokenHash: hashPreviewToken(token),
        nowMs,
        createdBy,
        batchId,
        prefillError,
        prefillFound: Array.isArray(found?.found) ? found.found : [],
      })
      const created = await store.createPreview(row.id, doc)
      if (!created) {
        results[i].status = 'skipped: already listed (preview exists)'
        continue
      }
      results[i].preview_link = previewLink(siteUrl, row.id, token)
      results[i].status = `created (prefill: ${describePrefill(found, prefillError)})`
    } catch (e) {
      results[i].status = `error: ${String(e?.message || e).slice(0, 120)}`
    }
  }

  const counts = results.reduce((acc, r) => {
    const k = r.status.split(/[:( ]/)[0]
    acc[k] = (acc[k] || 0) + 1
    return acc
  }, {})
  return { results, counts }
}

function describePrefill(found, err) {
  if (err) return `website not read (${err})`
  const f = Array.isArray(found?.found) ? found.found : []
  return f.length ? f.join(' ') : 'nothing found'
}

/** Why a row must be skipped, or null. */
async function alreadyKnown(store, row, nk) {
  if (nk === null) {
    const prev = await store.getPreview(row.id)
    if (prev) return prev.status === 'removed' ? 'skipped: removed by salon' : 'skipped: already listed (preview exists)'
    if (row.nameAreaKey) {
      const other = await store.findPreview({ nameAreaKey: row.nameAreaKey })
      if (other) return other.status === 'removed' ? 'skipped: removed by salon' : 'skipped: already listed (preview exists)'
    }
    if (row.websiteDomain) {
      const listing = await store.findListing({ websiteDomain: row.websiteDomain })
      if (listing) return 'skipped: already listed'
      const other = await store.findPreview({ websiteDomain: row.websiteDomain })
      if (other) return other.status === 'removed' ? 'skipped: removed by salon' : 'skipped: already listed (preview exists)'
    }
    return null
  }
  const listing = await store.findListing({ nameKey: nk })
  if (listing) return 'skipped: already listed'
  const other = await store.findPreview({ nameKey: nk })
  if (other) return other.status === 'removed' ? 'skipped: removed by salon' : 'skipped: already listed (preview exists)'
  return null
}

/**
 * Store backed by Firestore (Admin SDK `db`). `users` is where every listing, preview listing and
 * claimed venue lives; `outreach_previews` holds these previews.
 */
export function firestoreOutreachStore(db) {
  const first = async (q) => {
    const snap = await q.limit(1).get()
    return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() }
  }
  return {
    async getPreview(id) {
      const snap = await db.collection(OUTREACH_COLLECTION).doc(id).get()
      return snap.exists ? snap.data() : null
    },
    async findPreview(where) {
      const [field, value] = Object.entries(where)[0]
      return value ? first(db.collection(OUTREACH_COLLECTION).where(field, '==', value)) : null
    },
    async findListing(where) {
      const [field, value] = Object.entries(where)[0]
      return value ? first(db.collection('users').where(field, '==', value)) : null
    },
    /** create() fails if the doc exists, so two imports racing on the same salon can't both write. */
    async createPreview(id, doc) {
      try {
        await db.collection(OUTREACH_COLLECTION).doc(id).create(doc)
        return true
      } catch (e) {
        if (e?.code === 6 || e?.code === 'already-exists' || /ALREADY_EXISTS/i.test(String(e?.message))) return false
        throw e
      }
    },
  }
}

/* ---------- Viewing, claiming and removing ---------- */

/** Show "s•••@salon.co.uk" so the right person knows which address to sign in with. */
export function maskEmail(email) {
  const [user, domain] = String(email || '').split('@')
  if (!user || !domain) return ''
  return `${user[0]}${'•'.repeat(Math.min(3, Math.max(1, user.length - 1)))}@${domain}`
}

/**
 * Can this token holder view (and, with `claimantEmail`, claim) the preview right now?
 * Order: missing/removed -> already claimed -> bad token -> expired -> wrong email.
 * Pass `claimantEmail` only when claiming.
 */
export function outreachPreviewState(doc, rawToken, nowMs = Date.now(), { claimantEmail, claimantUid } = {}) {
  if (!doc || typeof doc !== 'object' || doc.status === 'removed') {
    return { ok: false, reason: 'not-found', message: 'This preview link is not valid.' }
  }
  if (doc.status === 'claimed' || doc.claimedBy) {
    if (claimantUid && doc.claimedBy === claimantUid) return { ok: false, reason: 'already-yours', message: 'You have already claimed this page.' }
    return { ok: false, reason: 'already-claimed', message: 'This page has already been claimed.' }
  }
  if (doc.status !== 'preview' || !verifyPreviewToken(rawToken, doc.claimTokenHash)) {
    return { ok: false, reason: 'invalid-token', message: 'This preview link is invalid or incomplete.' }
  }
  const expiresAt = toMillis(doc.claimExpiresAt)
  if (!expiresAt || nowMs > expiresAt) {
    return { ok: false, reason: 'expired', expiresAt, message: 'This preview link has expired. Reply to our email and we’ll send a fresh one.' }
  }
  if (claimantEmail !== undefined) {
    const want = String(doc.outreachEmail || '').trim().toLowerCase()
    const got = String(claimantEmail || '').trim().toLowerCase()
    if (!want || !got || want !== got) {
      return {
        ok: false,
        reason: 'wrong-email',
        emailHint: maskEmail(want),
        message: `Sign in with the email this link was sent to (${maskEmail(want)}) to claim this page.`,
      }
    }
  }
  return { ok: true, expiresAt }
}

/** "Remove this preview": needs the right token (an expired one still works: removing is always allowed). */
export function outreachRemoveState(doc, rawToken) {
  if (!doc || typeof doc !== 'object') return { ok: false, reason: 'not-found', message: 'This preview link is not valid.' }
  if (doc.status === 'removed') return { ok: true, already: true }
  if (doc.status === 'claimed' || doc.claimedBy) {
    return { ok: false, reason: 'already-claimed', message: 'This page has been claimed. Its owner can manage it from the business dashboard.' }
  }
  if (!verifyPreviewToken(rawToken, doc.claimTokenHash)) return { ok: false, reason: 'invalid-token', message: 'This preview link is invalid or incomplete.' }
  return { ok: true, already: false }
}

/** Fields dropped from a removed preview. The id, name, website and keys stay so a rerun skips it. */
export const REMOVED_PREVIEW_DROPS = [
  'claimTokenHash',
  'outreachEmail',
  'barberAddressLine1',
  'barberAddressCity',
  'barberAddressRegion',
  'postcode',
  'phone',
  'openingHours',
  'barberServices',
  'prefillFound',
]

/** What the token holder sees: venue fields only (never the email, token hash or ops fields). */
export function publicOutreachPreview(doc) {
  const d = doc || {}
  return {
    name: d.shopName || d.csvName || '',
    website: d.website || '',
    area: d.area || '',
    addressLine1: d.barberAddressLine1 || '',
    city: d.barberAddressCity || '',
    region: d.barberAddressRegion || '',
    postcode: d.postcode || '',
    phone: d.phone || '',
    openingHours: d.openingHours && typeof d.openingHours === 'object' ? d.openingHours : null,
    treatments: Array.isArray(d.barberServices)
      ? d.barberServices.map((t) => ({
          id: String(t.id || ''),
          name: String(t.name || ''),
          price: typeof t.price === 'number' ? t.price : null,
          duration: typeof t.duration === 'number' ? t.duration : null,
          ...(t.description ? { description: String(t.description) } : {}),
        }))
      : [],
  }
}

const COPY_TO_OWNER = [
  'shopName',
  'website',
  'websiteDomain',
  'nameKey',
  'area',
  'barberAddressLine1',
  'barberAddressCity',
  'barberAddressRegion',
  'postcode',
  'phone',
  'openingHours',
  'barberServices',
]

/**
 * The patch for the claimant's users/{uid} doc: a venue, but NOT public — listingStatus 'unlisted'
 * (hidden by isPublicVenue and every public list) and publishState 'draft' until they publish.
 * Fields the owner already has are kept (we never overwrite their own data with website data).
 */
export function buildOutreachClaimPatch(preview, previewId, target = {}, nowIso = new Date().toISOString(), claimantEmail = '') {
  const t = target || {}
  const patch = {
    role: t.role === 'admin' ? 'admin' : 'barber',
    listingStatus: 'unlisted',
    publishState: 'draft',
    claimed: true,
    claimedAt: nowIso,
    claimedFromOutreachPreviewId: previewId,
    listingSource: 'outreach',
    updatedAt: nowIso,
  }
  for (const f of COPY_TO_OWNER) {
    const v = preview?.[f]
    const has = t[f] !== undefined && t[f] !== null && t[f] !== '' && !(Array.isArray(t[f]) && !t[f].length)
    if (v !== undefined && v !== null && v !== '' && !has) patch[f] = v
  }
  if (!t.displayName && patch.shopName) patch.displayName = patch.shopName
  if (!t.contactEmail && claimantEmail) patch.contactEmail = String(claimantEmail).toLowerCase()
  // Anything the owner hasn't confirmed yet must be confirmed again after a claim.
  patch.detailsConfirmedAt = null
  patch.pricesConfirmedAt = null
  return patch
}

/* ---------- Publish checklist ---------- */

const filled = (v) => typeof v === 'string' && v.trim() !== ''

/**
 * The owner's checklist after a claim. Mirrors src/utils/publishChecklist.ts (keep in step).
 * details: name + address, confirmed. photo: a logo/photo. prices: every treatment has a price and
 * duration, confirmed. Publish needs all three.
 */
export function publishChecklist(d) {
  const doc = d || {}
  const services = Array.isArray(doc.barberServices) ? doc.barberServices.filter((s) => s && filled(s.name)) : []
  const priced = services.length > 0 && services.every((s) => Number(s.price) > 0 && Number(s.duration) > 0)
  const steps = {
    details: filled(doc.shopName) && filled(doc.barberAddressLine1) && !!doc.detailsConfirmedAt,
    photo: filled(doc.barberLogoDataUrl) || filled(doc.logoUrl) || (Array.isArray(doc.photos) && doc.photos.some(filled)),
    prices: priced && !!doc.pricesConfirmedAt,
  }
  const published = doc.publishState === 'published' || (doc.listingStatus !== 'unlisted' && doc.publishState !== 'draft')
  const missing = Object.entries(steps).filter(([, ok]) => !ok).map(([k]) => k)
  return { steps, published, canPublish: missing.length === 0, missing, pricedTreatments: priced }
}

export function buildPublishPatch(nowIso = new Date().toISOString()) {
  return { listingStatus: 'listed', publishState: 'published', publishedAt: nowIso, updatedAt: nowIso }
}

/* ---------- Nudge ---------- */

/** Due a nudge: claimed >= 2 days ago, never nudged, owner hasn't published. */
export function nudgeDue(preview, ownerDoc, nowMs = Date.now()) {
  if (!preview || preview.status !== 'claimed' || !preview.claimedBy) return false
  if (preview.nudgeSentAt) return false
  const claimedAt = toMillis(preview.claimedAt)
  if (!claimedAt || nowMs - claimedAt < NUDGE_AFTER_MS) return false
  if (!ownerDoc) return false
  return !publishChecklist(ownerDoc).published
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

export function outreachNudgeEmail({ shopName, siteUrl, checklist }) {
  const name = String(shopName || 'your salon')
  const url = `${String(siteUrl).replace(/\/+$/, '')}/business/profile`
  const labels = { details: 'Check your details', photo: 'Add a photo', prices: 'Confirm your prices' }
  const todo = (checklist?.missing || []).map((k) => labels[k]).filter(Boolean)
  const list = [...todo, 'Publish']
  return {
    subject: `${name} isn’t live on Primpy yet`,
    text: [
      `Hi,`,
      ``,
      `You claimed ${name} on Primpy two days ago, but the page isn’t published yet, so customers can’t see it.`,
      ``,
      `What’s left:`,
      ...list.map((l) => `- ${l}`),
      ``,
      `Finish here: ${url}`,
      ``,
      `Nothing is public until you press Publish. This is the only reminder we’ll send.`,
      ``,
      `Primpy`,
    ].join('\n'),
    html: `<p>Hi,</p><p>You claimed <strong>${escHtml(name)}</strong> on Primpy two days ago, but the page isn’t published yet, so customers can’t see it.</p><p>What’s left:</p><ul>${list
      .map((l) => `<li>${escHtml(l)}</li>`)
      .join('')}</ul><p><a href="${escHtml(url)}">Finish your page</a></p><p>Nothing is public until you press Publish. This is the only reminder we’ll send.</p><p>Primpy</p>`,
  }
}
