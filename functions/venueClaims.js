/**
 * "Claim your listing" for venues imported by the listing API (`primpy_upsertVenueListing`,
 * status "listed"): public `users` docs with no Firebase Auth user behind them.
 *
 * Flow (SUPPLY agent):
 *  1. Anyone on the venue page taps "Is this your business? Claim it" and files a
 *     `venue_claim_requests` doc (create-only in firestore.rules; status "pending").
 *  2. A Primpy admin checks the claimant (e.g. calls the venue's listed phone number) and calls
 *     `primpy_reviewVenueClaim` { requestId, decision: "approve" | "reject" }. Approving stores a
 *     hashed one-time token on the listing (`ownerClaim*` fields), emails the claimant a
 *     `/claim/{venueId}?token=…` link and returns the link to the admin.
 *  3. The claimant opens the link, signs in / signs up with the SAME email they gave, and calls
 *     `primpy_claimListedVenue` { venueId, token }. The listing moves onto their own
 *     `users/{uid}` doc (role barber, like the preview claim), the imported doc is marked claimed
 *     and points at the new one (`claimedBy`), and its bookings follow.
 *
 * Unlike the private preview flow (previewClaim.js) the listing stays live and bookable the
 * whole time. Pure helpers only; Firebase wiring is in index.js.
 */
import { hashPreviewToken, toMillis, verifyPreviewToken } from './previewClaim.js'

export const CLAIM_LINK_TTL_DAYS = 14
export const CLAIM_LINK_TTL_MS = CLAIM_LINK_TTL_DAYS * 86_400_000
export const CLAIM_REQUESTS = 'venue_claim_requests'

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** Validate the admin's review call. */
export function parseReviewInput(d) {
  const data = d && typeof d === 'object' ? d : {}
  const requestId = typeof data.requestId === 'string' ? data.requestId.trim() : ''
  if (!ID_RE.test(requestId)) return { ok: false, message: 'Missing or invalid requestId.' }
  if (data.decision !== 'approve' && data.decision !== 'reject') {
    return { ok: false, message: 'decision must be "approve" or "reject".' }
  }
  const note = typeof data.note === 'string' ? data.note.trim().slice(0, 500) : ''
  return { ok: true, value: { requestId, decision: data.decision, note } }
}

/** Validate the claimant's claim call. */
export function parseClaimInput(d) {
  const data = d && typeof d === 'object' ? d : {}
  const venueId = typeof data.venueId === 'string' ? data.venueId.trim() : ''
  const token = typeof data.token === 'string' ? data.token.trim() : ''
  if (!ID_RE.test(venueId) || !token || token.length > 200) {
    return { ok: false, message: 'This claim link is missing its venue or token.' }
  }
  return { ok: true, value: { venueId, token } }
}

/** True for a live listing created by the listing API that nobody has claimed yet. */
export function isClaimableListing(doc) {
  return (
    !!doc &&
    doc.role === 'barber' &&
    doc.listingCreatedVia === 'primpy_upsertVenueListing' &&
    doc.claimed !== true &&
    !doc.claimedBy &&
    doc.listingStatus !== 'claimed' &&
    doc.listingStatus !== 'unlisted' &&
    doc.listingStatus !== 'preview'
  )
}

/**
 * Can an admin act on this request for this venue? Approving an already-approved request
 * re-issues the link (the old one stops working); rejected/claimed requests are final.
 */
export function reviewState(request, venue, decision) {
  if (!request) return { ok: false, code: 'failed-precondition', message: 'Claim request not found.' }
  if (request.status === 'claimed' || request.status === 'rejected' || request.status === 'revoked') {
    return { ok: false, code: 'failed-precondition', message: `This request is already ${request.status}.` }
  }
  if (decision === 'reject') return { ok: true }
  if (!isClaimableListing(venue)) {
    return { ok: false, code: 'failed-precondition', message: 'This venue is not an unclaimed imported listing any more.' }
  }
  return { ok: true }
}

/** Fields written on approval: on the venue doc (hash only) and on the request. */
export function buildApproval({ requestId, rawToken, reviewerUid, supportRef = null, note = '', nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString()
  const expiresAt = new Date(nowMs + CLAIM_LINK_TTL_MS).toISOString()
  return {
    venuePatch: {
      ownerClaimTokenHash: hashPreviewToken(rawToken),
      ownerClaimExpiresAt: expiresAt,
      ownerClaimRequestId: requestId,
      ...(supportRef ? { ownerClaimSupportRef: supportRef } : {}),
      updatedAt: nowIso,
    },
    requestPatch: {
      status: 'approved',
      reviewedAt: nowIso,
      reviewedBy: reviewerUid,
      reviewNote: note,
      linkExpiresAt: expiresAt,
      ...(supportRef ? { supportRef } : {}),
    },
    expiresAt,
  }
}

export function buildRejection({ reviewerUid, supportRef = null, note = '', nowMs = Date.now() }) {
  return {
    status: 'rejected',
    reviewedAt: new Date(nowMs).toISOString(),
    reviewedBy: reviewerUid,
    reviewNote: note,
    ...(supportRef ? { supportRef } : {}),
  }
}

/** The link the claimant gets. */
export function claimUrl(siteUrl, venueId, rawToken) {
  return `${String(siteUrl).replace(/\/+$/, '')}/claim/${encodeURIComponent(venueId)}?token=${encodeURIComponent(rawToken)}`
}

const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '')

/**
 * Can the signed-in user (uid, email from their ID token) claim this listing with this token?
 * `request` is the venue_claim_requests doc named by the listing's `ownerClaimRequestId`.
 */
export function listedClaimState(venueId, venue, request, rawToken, { uid, email }, nowMs = Date.now()) {
  if (venue && (venue.claimed === true || venue.claimedBy || venue.listingStatus === 'claimed')) {
    if (venue.claimedBy && venue.claimedBy === uid) return { ok: false, reason: 'already-yours', message: 'You already manage this venue.' }
    return { ok: false, reason: 'already-claimed', message: 'This venue has already been claimed.' }
  }
  if (!isClaimableListing(venue) || !venue.ownerClaimTokenHash) {
    return { ok: false, reason: 'not-found', message: 'This claim link is not valid.' }
  }
  if (!verifyPreviewToken(rawToken, venue.ownerClaimTokenHash)) {
    return { ok: false, reason: 'invalid-token', message: 'This claim link is invalid or has been replaced by a newer one.' }
  }
  const expiresAt = toMillis(venue.ownerClaimExpiresAt)
  if (expiresAt > 0 && nowMs > expiresAt) {
    return { ok: false, reason: 'expired', message: 'This claim link has expired. Ask the Primpy team for a fresh one.' }
  }
  if (!request || request.status !== 'approved' || request.venueId !== venueId) {
    return { ok: false, reason: 'not-found', message: 'This claim link is not valid.' }
  }
  if (!normEmail(email) || normEmail(email) !== normEmail(request.claimantEmail)) {
    return {
      ok: false,
      reason: 'wrong-account',
      message: 'Log in with the email address you gave when you asked to claim this venue.',
    }
  }
  return { ok: true, expiresAt }
}

/** Patch for the imported listing once it has moved to the owner's doc. */
export function buildListingClaimedPatch(uid, nowIso) {
  return {
    role: 'barber_claimed',
    listingStatus: 'claimed',
    claimed: true,
    claimedBy: uid,
    claimedAt: nowIso,
    updatedAt: nowIso,
  }
}

/**
 * The venue id this listing moved to when its owner claimed it, or null. `claimedBy` is only set
 * once a claim completes, never by a request or its approval. Same rules as src/utils/venueMove.ts.
 */
export function movedVenueId(id, doc) {
  const to = doc?.claimedBy
  return typeof to === 'string' && to && to !== id ? to : null
}

const MAX_HOPS = 2

/**
 * Where an old link to a claimed listing should go: the owner's venue id, or null. Null for
 * anything else (unknown, unclaimed, preview, or an owner page that isn't public), so an answer
 * never says whether a private listing exists.
 */
export async function claimedVenueRedirect(id, read) {
  if (typeof id !== 'string' || !ID_RE.test(id)) return null
  let at = id
  for (let hop = 0; ; hop++) {
    const doc = await read(at)
    const to = movedVenueId(at, doc)
    if (!to) {
      const isPublic =
        ['barber', 'admin'].includes(doc?.role) && !['preview', 'claimed', 'unlisted'].includes(doc.listingStatus)
      return isPublic && at !== id ? at : null
    }
    if (hop >= MAX_HOPS || !ID_RE.test(to)) return null
    at = to
  }
}

export const OWNER_CLAIM_FIELDS = ['ownerClaimTokenHash', 'ownerClaimExpiresAt', 'ownerClaimRequestId', 'ownerClaimSupportRef']

/** Email to the claimant with their link (includes supportRef for tracking). */
export function claimLinkEmail({ venueName, claimantName, url, expiresAt, supportRef = null }) {
  const name = String(claimantName || '').trim() || 'there'
  const venue = String(venueName || 'your venue')
  const until = new Date(expiresAt).toUTCString().slice(0, 16)
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const subject = `Claim ${venue} on Primpy`
  const refLine = supportRef ? `Support reference: ${supportRef}` : ''
  const text = [
    `Hi ${name},`,
    '',
    `Thanks for asking to manage ${venue} on Primpy. Use this link to claim it:`,
    url,
    '',
    `Log in or sign up with this email address. The link works until ${until}.`,
    ...(refLine ? ['', refLine] : []),
    '',
    '— Primpy · primpy.app',
  ].join('\n')
  const html = `<!doctype html><html><body style="margin:0;background:#f6f4ef;font-family:Helvetica,Arial,sans-serif;color:#1d2b2a">
<div style="max-width:520px;margin:0 auto;padding:24px"><div style="font-weight:800;font-size:22px;color:#0f766e;margin-bottom:16px">Primpy</div>
<div style="background:#fff;border-radius:14px;padding:22px"><p>Hi ${esc(name)},</p>
<p>Thanks for asking to manage <b>${esc(venue)}</b> on Primpy.</p>
<p><a href="${esc(url)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700">Claim ${esc(venue)}</a></p>
<p style="font-size:14px;color:#555">Log in or sign up with this email address. The link works until ${esc(until)}.</p>${supportRef ? `<p style="font-size:12px;color:#777;margin-top:16px">Support reference: <code>${esc(supportRef)}</code></p>` : ''}</div></div></body></html>`
  return { subject, text, html }
}
