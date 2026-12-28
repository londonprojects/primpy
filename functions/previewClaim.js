/**
 * Pure helpers for Primpy's Private Preview & One-Click Claim flow.
 *
 * Kept free of Firebase imports so every rule is unit-tested directly with `node --test`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const PREVIEW_TTL_DAYS = 30
export const PREVIEW_TTL_MS = PREVIEW_TTL_DAYS * 86_400_000

/** Generate a high-entropy URL-safe preview/claim token (raw token goes only in the link). */
export function generatePreviewToken() {
  return randomBytes(24).toString('base64url')
}

/** Hex-encoded SHA-256 hash stored on the preview doc so the raw token is never persisted. */
export function hashPreviewToken(rawToken) {
  return createHash('sha256').update(String(rawToken ?? '').trim(), 'utf8').digest('hex')
}

/** Constant-time check of a raw preview token against its stored SHA-256 hex digest. */
export function verifyPreviewToken(rawToken, storedHash) {
  if (typeof rawToken !== 'string' || typeof storedHash !== 'string') return false
  const raw = rawToken.trim()
  const hash = storedHash.trim().toLowerCase()
  if (!raw || !/^[0-9a-f]{64}$/.test(hash)) return false
  const actual = createHash('sha256').update(raw, 'utf8').digest()
  const expected = Buffer.from(hash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Read a timestamp in ms from an ISO string, number, or Firestore Timestamp-like object. */
export function toMillis(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const parsed = Date.parse(v)
    return Number.isFinite(parsed) ? parsed : 0
  }
  if (v && typeof v === 'object' && typeof v.toMillis === 'function') {
    return v.toMillis()
  }
  return 0
}

/**
 * Pure: validate whether a preview doc can be viewed or claimed with `rawToken` at `nowMs`.
 */
export function previewClaimState(doc, rawToken, nowMs = Date.now()) {
  if (!doc || typeof doc !== 'object') {
    return { ok: false, reason: 'not-found', message: 'This preview link is not valid.' }
  }
  if (doc.claimed === true || doc.listingStatus === 'claimed' || doc.claimedBy) {
    return {
      ok: false,
      reason: 'already-claimed',
      claimedBy: typeof doc.claimedBy === 'string' ? doc.claimedBy : null,
      message: 'This venue listing has already been claimed.',
    }
  }
  if (doc.listingStatus !== 'preview' && doc.role !== 'barber_preview') {
    return { ok: false, reason: 'not-found', message: 'This preview link is not valid.' }
  }
  if (!verifyPreviewToken(rawToken, doc.claimTokenHash)) {
    return { ok: false, reason: 'invalid-token', message: 'This preview link is invalid or incomplete.' }
  }
  const expiresAt = toMillis(doc.claimExpiresAt)
  if (expiresAt > 0 && nowMs > expiresAt) {
    return { ok: false, reason: 'expired', expiresAt, message: 'This preview link has expired. Ask the Primpy team for a fresh link.' }
  }
  return { ok: true, expiresAt }
}

/** Safe public representation of a preview venue (strips claimTokenHash and internal ops fields). */
export function sanitizePreviewVenue(doc) {
  const d = doc || {}
  return {
    shopName: d.shopName || d.displayName || 'Beauty venue',
    displayName: d.displayName || d.shopName || 'Beauty venue',
    bio: d.bio || '',
    phone: d.phone || d.barberPhone || '',
    website: d.website || '',
    barberAddressLine1: d.barberAddressLine1 || '',
    barberAddressCity: d.barberAddressCity || '',
    barberAddressRegion: d.barberAddressRegion || '',
    postcode: d.postcode || '',
    area: d.area || '',
    barberLogoDataUrl: d.barberLogoDataUrl || '',
    logoUrl: d.logoUrl || '',
    photos: Array.isArray(d.photos) ? d.photos : [],
    barberServices: Array.isArray(d.barberServices) ? d.barberServices : [],
    openingHours: d.openingHours || null,
    depositPercent: d.depositPercent ?? null,
    barberLat: d.barberLat ?? d.lat ?? d.coordinate?.latitude ?? null,
    barberLng: d.barberLng ?? d.lng ?? d.coordinate?.longitude ?? null,
    barberAverageRating: d.barberAverageRating ?? 0,
    barberReviewCount: d.barberReviewCount ?? 0,
  }
}

const CLAIMABLE_FIELDS = [
  'shopName',
  'bio',
  'phone',
  'barberPhone',
  'contactEmail',
  'website',
  'websiteDomain',
  'nameKey',
  'barberAddressLine1',
  'barberAddressCity',
  'barberAddressRegion',
  'postcode',
  'area',
  'barberLogoDataUrl',
  'logoUrl',
  'photos',
  'barberServices',
  'openingHours',
  'depositPercent',
  'coordinate',
  'barberLat',
  'barberLng',
  'spotSlotsCompanyId',
  'spotSlotsTourId',
  'listingSource',
  'payAtSalonOnly',
]

/**
 * Pure: build the Firestore patch to apply to `users/{uid}` when the owner claims a preview listing.
 */
export function buildClaimedProfilePatch(previewDoc, previewId, targetDoc = {}, nowIso = new Date().toISOString()) {
  const patch = {
    role: targetDoc?.role === 'admin' ? 'admin' : 'barber',
    listingStatus: 'listed',
    claimed: true,
    claimedAt: nowIso,
    claimedFromPreviewId: previewId,
    updatedAt: nowIso,
  }
  for (const field of CLAIMABLE_FIELDS) {
    const val = previewDoc?.[field]
    if (val !== undefined && val !== null && val !== '') {
      patch[field] = val
    }
  }
  if (!targetDoc?.displayName && (previewDoc?.displayName || previewDoc?.shopName)) {
    patch.displayName = previewDoc.displayName || previewDoc.shopName
  }
  return patch
}
