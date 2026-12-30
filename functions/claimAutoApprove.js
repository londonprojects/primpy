/**
 * Auto-approval of "claim your listing" requests (venueClaims.js) by email domain.
 *
 * A request is approved without a person only when ALL of these hold; anything else stays in the
 * admin queue exactly as before:
 *   - the claimant was signed in when they asked, and Firebase says their email is verified and
 *     is the email on the request;
 *   - that email's domain is exactly the venue's own website domain (www. ignored);
 *   - neither domain is a free email provider (gmail, outlook...) or a booking/website platform
 *     (treatwell, fresha, wix...), where many unrelated people share one domain;
 *   - the listing is still an unclaimed imported listing with no live claim link already out.
 *
 * Approval works as an admin approval does: a hashed one-time token, a 14-day link emailed at
 * once. Admins get a daily digest of auto-approvals, each with a revoke link (signed, see
 * revokeSignature). Pure helpers only; Firebase wiring is in index.js.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { isClaimableListing } from './venueClaims.js'
import { websiteDomain } from './venueListingApi.js'
import { toMillis } from './previewClaim.js'

/** Free and consumer mailbox providers: anyone can have an address there. */
export const FREE_EMAIL_DOMAINS = Object.freeze([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.co.uk',
  'msn.com', 'windowslive.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com', 'icloud.com',
  'me.com', 'mac.com', 'aol.com', 'aol.co.uk', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.co.uk',
  'gmx.net', 'mail.com', 'zoho.com', 'zohomail.eu', 'yandex.com', 'yandex.ru', 'fastmail.com', 'hey.com',
  'tutanota.com', 'tuta.io', 'btinternet.com', 'btopenworld.com', 'sky.com', 'virginmedia.com', 'ntlworld.com',
  'blueyonder.co.uk', 'talktalk.net', 'tiscali.co.uk', 'orange.net', 'plus.com', 'mail.ru', 'qq.com', '163.com',
])

/** Booking, marketplace and site-builder platforms: their domains belong to many venues. */
export const PLATFORM_DOMAINS = Object.freeze([
  'treatwell.co.uk', 'treatwell.com', 'fresha.com', 'booksy.com', 'vagaro.com', 'mindbodyonline.com', 'mindbody.io',
  'phorest.com', 'timely.com', 'gettimely.com', 'salonized.com', 'shedul.com', 'styleseat.com', 'glossgenius.com',
  'schedulicity.com', 'setmore.com', 'simplybook.me', 'acuityscheduling.com', 'calendly.com', 'squareup.com',
  'square.site', 'booker.com', 'slick.co.uk', 'salonized.co.uk', 'bookings.gettimely.com', 'wix.com', 'wixsite.com',
  'squarespace.com', 'godaddysites.com', 'wordpress.com', 'weebly.com', 'business.site', 'google.com', 'facebook.com',
  'instagram.com', 'linktr.ee', 'primpy.app', 'spotslots.com',
])

const BLOCKED = new Set([...FREE_EMAIL_DOMAINS, ...PLATFORM_DOMAINS])
/** Families with many country domains (yahoo.fr, hotmail.it, outlook.de, gmx.de...). */
const BLOCKED_FAMILIES = ['yahoo', 'hotmail', 'outlook', 'live', 'gmx', 'aol', 'web', 'orange', 'yandex', 'treatwell', 'fresha', 'booksy']

const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')

/** The domain part of an email, lowercased, or ''. */
export function emailDomain(email) {
  const e = norm(email)
  const at = e.lastIndexOf('@')
  if (at < 1 || at === e.length - 1) return ''
  const d = e.slice(at + 1).replace(/\.+$/, '')
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : ''
}

/** True for a free mail provider or booking/website platform domain (or any subdomain of one). */
export function isBlockedDomain(domain) {
  const d = norm(domain).replace(/^www\./, '')
  if (!d) return true
  for (const b of BLOCKED) if (d === b || d.endsWith(`.${b}`)) return true
  const first = d.split('.')[0]
  return BLOCKED_FAMILIES.includes(first)
}

/** The venue's own website domain, or ''. */
export function venueDomain(venue) {
  const stored = norm(venue?.websiteDomain).replace(/^www\./, '')
  if (stored) return stored
  return websiteDomain(venue?.website) || ''
}

/**
 * Should this request be approved now, without a person?
 * `claimant`: { email, emailVerified } from Firebase Auth for request.uid (null if not signed in).
 * @returns {{ auto: true, domain: string } | { auto: false, reason: string }}
 */
export function autoApproveDecision({ request, venue, claimant, nowMs = Date.now() }) {
  if (!request || request.status !== 'pending') return { auto: false, reason: 'not_pending' }
  if (!request.uid || !claimant) return { auto: false, reason: 'not_signed_in' }
  if (claimant.emailVerified !== true) return { auto: false, reason: 'email_not_verified' }
  if (norm(claimant.email) !== norm(request.claimantEmail)) return { auto: false, reason: 'email_not_account_email' }
  const mail = emailDomain(request.claimantEmail)
  if (!mail) return { auto: false, reason: 'bad_email' }
  if (isBlockedDomain(mail)) return { auto: false, reason: 'free_or_platform_email' }
  const site = venueDomain(venue)
  if (!site) return { auto: false, reason: 'no_website' }
  if (isBlockedDomain(site)) return { auto: false, reason: 'platform_website' }
  if (mail !== site) return { auto: false, reason: 'domain_mismatch' }
  if (!isClaimableListing(venue)) return { auto: false, reason: 'not_claimable' }
  // Never replace a link someone already holds (an admin approval or an earlier auto-approval).
  if (venue.ownerClaimTokenHash && toMillis(venue.ownerClaimExpiresAt) > nowMs) return { auto: false, reason: 'link_already_out' }
  return { auto: true, domain: mail }
}

/* ---------------- revoke links in the admin digest ---------------- */

export const REVOKE_LINK_TTL_MS = 7 * 86_400_000

/** HMAC of the request id and link expiry, hex. */
export function revokeSignature(secret, requestId, expMs) {
  return createHmac('sha256', String(secret)).update(`primpy-claim-revoke|${requestId}|${expMs}`).digest('hex')
}

export function revokeUrl(siteFnUrl, secret, requestId, nowMs = Date.now()) {
  const exp = nowMs + REVOKE_LINK_TTL_MS
  const q = new URLSearchParams({ r: requestId, e: String(exp), s: revokeSignature(secret, requestId, exp) })
  return `${String(siteFnUrl).replace(/\/+$/, '')}?${q}`
}

/** Check a revoke link's parameters. */
export function verifyRevoke(secret, { r, e, s }, nowMs = Date.now()) {
  if (!secret || typeof r !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(r)) return { ok: false, reason: 'bad_link' }
  const exp = Number(e)
  if (!Number.isFinite(exp) || typeof s !== 'string' || !/^[0-9a-f]{64}$/.test(s)) return { ok: false, reason: 'bad_link' }
  const want = Buffer.from(revokeSignature(secret, r, exp), 'hex')
  const got = Buffer.from(s, 'hex')
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'bad_link' }
  if (nowMs > exp) return { ok: false, reason: 'expired' }
  return { ok: true, requestId: r }
}

/* ---------------- revocation ---------------- */

/**
 * What revoking a request changes, so the listing can be claimed again.
 *  - Link not used yet: the request is revoked and the listing's claim link removed.
 *  - Already claimed with it: the imported listing goes back to an unclaimed live listing, and the
 *    claimant's own venue copy is taken down (their account stays, as a customer account).
 * Returns null when there is nothing to revoke. Field deletes are listed in `*Delete`.
 */
export function buildRevocation({ requestId, request, venue, claimantDoc = null, reviewerUid, nowIso }) {
  if (!request || !['approved', 'claimed'].includes(request.status)) return null
  const requestPatch = { status: 'revoked', revokedAt: nowIso, revokedBy: reviewerUid }
  const venueDelete = []
  let venuePatch = null
  let claimantPatch = null
  let moveBookingsFrom = null
  if (request.status === 'approved') {
    if (venue && venue.ownerClaimRequestId === requestId) {
      venuePatch = { updatedAt: nowIso }
      venueDelete.push('ownerClaimTokenHash', 'ownerClaimExpiresAt', 'ownerClaimRequestId', 'ownerClaimSupportRef')
    }
  } else {
    const uid = request.claimedBy
    if (venue && uid && venue.claimedBy === uid) {
      venuePatch = { role: 'barber', listingStatus: 'listed', claimed: false, updatedAt: nowIso, claimRevokedAt: nowIso }
      venueDelete.push('claimedBy', 'claimedAt', 'ownerClaimTokenHash', 'ownerClaimExpiresAt', 'ownerClaimRequestId', 'ownerClaimSupportRef')
      if (claimantDoc && claimantDoc.claimedFromListingId === request.venueId) {
        claimantPatch = { role: 'customer', listingStatus: 'unlisted', claimed: false, claimRevokedAt: nowIso, updatedAt: nowIso }
        moveBookingsFrom = uid
      }
    }
  }
  return { requestPatch, venuePatch, venueDelete, claimantPatch, moveBookingsFrom }
}

/* ---------------- daily digest ---------------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** items: [{ requestId, venueName, venueId, claimantName, claimantEmail, domain, status, at, revokeUrl }] */
export function digestEmail(items, { day, adminUrl }) {
  const subject = `Primpy: ${items.length} claim${items.length === 1 ? '' : 's'} auto-approved (${day})`
  const line = (i) => `- ${i.venueName} — ${i.claimantName} <${i.claimantEmail}> (${i.domain}), ${i.status}. Revoke: ${i.revokeUrl}`
  const text = [
    `These listing claims were approved automatically in the last 24 hours because the claimant's verified email matches the venue's website domain.`,
    '',
    ...items.map(line),
    '',
    `Review all claims: ${adminUrl}`,
  ].join('\n')
  const rows = items
    .map(
      (i) => `<tr><td style="padding:8px;border-top:1px solid #eee"><b>${esc(i.venueName)}</b><br><span style="color:#666;font-size:13px">${esc(i.claimantName)} &lt;${esc(i.claimantEmail)}&gt; · ${esc(i.domain)} · ${esc(i.status)}</span></td>
<td style="padding:8px;border-top:1px solid #eee;text-align:right"><a href="${esc(i.revokeUrl)}" style="background:#b42318;color:#fff;text-decoration:none;padding:8px 12px;border-radius:8px;font-weight:700">Revoke</a></td></tr>`,
    )
    .join('')
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d2b2a"><div style="max-width:620px;margin:0 auto;padding:20px">
<h2 style="color:#0f766e">Auto-approved claims</h2><p>Approved automatically in the last 24 hours (verified email on the venue's own website domain).</p>
<table style="width:100%;border-collapse:collapse">${rows}</table><p><a href="${esc(adminUrl)}">Review all claims</a></p></div></body></html>`
  return { subject, text, html }
}
