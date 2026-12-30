import test from 'node:test'
import assert from 'node:assert/strict'
import {
  autoApproveDecision,
  buildRevocation,
  digestEmail,
  emailDomain,
  isBlockedDomain,
  revokeUrl,
  verifyRevoke,
} from '../claimAutoApprove.js'
import { CLAIM_LINK_TTL_DAYS, buildApproval, buildListingClaimedPatch, isClaimableListing, listedClaimState } from '../venueClaims.js'
import { buildClaimedProfilePatch } from '../previewClaim.js'

const NOW = Date.parse('2026-12-30T12:00:00Z')
const venue = () => ({
  role: 'barber',
  shopName: 'Hairways Putney',
  listingCreatedVia: 'primpy_upsertVenueListing',
  listingStatus: 'listed',
  website: 'https://www.hairwaysputney.co.uk/',
  websiteDomain: 'hairwaysputney.co.uk',
})
const request = (email = 'mary@hairwaysputney.co.uk', extra = {}) => ({
  venueId: 'v1', venueName: 'Hairways Putney', claimantName: 'Mary', claimantEmail: email, role: 'owner', status: 'pending', uid: 'u1', ...extra,
})
const verified = (email = 'mary@hairwaysputney.co.uk') => ({ email, emailVerified: true })
const decide = (req, claimant = verified(req.claimantEmail), v = venue()) => autoApproveDecision({ request: req, venue: v, claimant, nowMs: NOW })

test('matching verified email domain auto-approves', () => {
  assert.deepEqual(decide(request()), { auto: true, domain: 'hairwaysputney.co.uk' })
  // case and www. don't matter
  assert.equal(decide(request('Mary@HairwaysPutney.co.uk'), verified('mary@hairwaysputney.co.uk')).auto, true)
  assert.equal(decide(request(), verified(), { ...venue(), websiteDomain: undefined }).auto, true) // falls back to website
})

test('free email providers always queue, even when the venue "website" is the same provider', () => {
  for (const email of ['mary@gmail.com', 'mary@outlook.com', 'mary@hotmail.co.uk', 'mary@yahoo.fr', 'mary@icloud.com', 'mary@btinternet.com']) {
    const v = { ...venue(), websiteDomain: emailDomain(email) }
    assert.equal(decide(request(email), verified(email), v).reason, 'free_or_platform_email', email)
  }
})

test('booking platforms never auto-match', () => {
  for (const d of ['treatwell.co.uk', 'fresha.com', 'booksy.com', 'mysalon.wixsite.com', 'square.site']) {
    assert.equal(isBlockedDomain(d), true, d)
    const email = `owner@${d}`
    assert.equal(decide(request(email), verified(email), { ...venue(), websiteDomain: d }).auto, false, d)
  }
  // venue website on a platform, claimant on their own domain: queued
  const v = { ...venue(), websiteDomain: undefined, website: 'https://www.fresha.com/a/hairways' }
  assert.equal(decide(request(), verified(), v).auto, false)
})

test('mismatched or unverified email queues', () => {
  assert.equal(decide(request('mary@otherhair.co.uk')).reason, 'domain_mismatch')
  assert.equal(decide(request('mary@hairwaysputney.co.uk.evil.com')).reason, 'domain_mismatch')
  assert.equal(decide(request('mary@sub.hairwaysputney.co.uk')).reason, 'domain_mismatch')
  assert.equal(decide(request(), { email: 'mary@hairwaysputney.co.uk', emailVerified: false }).reason, 'email_not_verified')
  assert.equal(decide(request(), verified('someone@hairwaysputney.co.uk')).reason, 'email_not_account_email')
  assert.equal(decide(request('mary@hairwaysputney.co.uk', { uid: undefined }), null).reason, 'not_signed_in')
  assert.equal(decide(request(), verified(), { ...venue(), websiteDomain: undefined, website: undefined }).reason, 'no_website')
})

test('never replaces a live link or a claimed listing', () => {
  const out = { ...venue(), ownerClaimTokenHash: 'h', ownerClaimExpiresAt: new Date(NOW + 86_400_000).toISOString() }
  assert.equal(decide(request(), verified(), out).reason, 'link_already_out')
  const stale = { ...out, ownerClaimExpiresAt: new Date(NOW - 1000).toISOString() }
  assert.equal(decide(request(), verified(), stale).auto, true)
  assert.equal(decide(request(), verified(), { ...venue(), claimed: true }).reason, 'not_claimable')
  assert.equal(decide(request('mary@hairwaysputney.co.uk', { status: 'approved' })).reason, 'not_pending')
})

test('auto-approval uses the hashed one-time token with a 14-day link', () => {
  assert.equal(CLAIM_LINK_TTL_DAYS, 14)
  const a = buildApproval({ requestId: 'r1', rawToken: 'raw-token-123', reviewerUid: 'auto-email-domain', nowMs: NOW })
  assert.notEqual(a.venuePatch.ownerClaimTokenHash, 'raw-token-123')
  assert.equal(Date.parse(a.expiresAt) - NOW, 14 * 86_400_000)
})

/** Apply a revocation plan the way index.js does (deletes as field removal). */
const applyPlan = (doc, patch, deletes = []) => {
  const out = { ...doc, ...patch }
  for (const f of deletes) delete out[f]
  return out
}

test('revoking an approved, unused claim makes the listing claimable again and kills the link', () => {
  const a = buildApproval({ requestId: 'r1', rawToken: 'tok-1', reviewerUid: 'auto-email-domain', nowMs: NOW })
  const v = { ...venue(), ...a.venuePatch }
  const req = { ...request(), ...a.requestPatch }
  assert.equal(listedClaimState('v1', v, req, 'tok-1', { uid: 'u1', email: 'mary@hairwaysputney.co.uk' }, NOW).ok, true)
  const plan = buildRevocation({ requestId: 'r1', request: req, venue: v, reviewerUid: 'admin1', nowIso: new Date(NOW).toISOString() })
  const after = applyPlan(v, plan.venuePatch, plan.venueDelete)
  const reqAfter = { ...req, ...plan.requestPatch }
  assert.equal(reqAfter.status, 'revoked')
  assert.equal(isClaimableListing(after), true)
  assert.equal(after.ownerClaimTokenHash, undefined)
  assert.equal(listedClaimState('v1', after, reqAfter, 'tok-1', { uid: 'u1', email: 'mary@hairwaysputney.co.uk' }, NOW).ok, false)
  // and a fresh request can be auto-approved again
  assert.equal(decide(request(), verified(), after).auto, true)
})

test('revoking a completed claim puts the listing back and takes the copy down', () => {
  const nowIso = new Date(NOW).toISOString()
  const v = { ...venue(), ...buildListingClaimedPatch('u1', nowIso) }
  assert.equal(isClaimableListing(v), false)
  const claimant = { ...buildClaimedProfilePatch(venue(), 'v1', {}, nowIso), claimedFromListingId: 'v1' }
  const req = { ...request(), status: 'claimed', claimedBy: 'u1' }
  const plan = buildRevocation({ requestId: 'r1', request: req, venue: v, claimantDoc: claimant, reviewerUid: 'admin1', nowIso })
  const after = applyPlan(v, plan.venuePatch, plan.venueDelete)
  assert.equal(isClaimableListing(after), true)
  assert.equal(after.claimedBy, undefined)
  assert.equal(plan.claimantPatch.role, 'customer')
  assert.equal(plan.claimantPatch.listingStatus, 'unlisted')
  assert.equal(plan.moveBookingsFrom, 'u1')
  // nothing to revoke on a pending or rejected request
  assert.equal(buildRevocation({ requestId: 'r1', request: request(), venue: v, reviewerUid: 'a', nowIso }), null)
})

test('revoke links are signed, expire, and can\'t be retargeted', () => {
  const url = new URL(revokeUrl('https://fn.example/primpy_revokeAutoClaim', 'sekret', 'r1', NOW))
  const p = Object.fromEntries(url.searchParams)
  assert.deepEqual(verifyRevoke('sekret', p, NOW), { ok: true, requestId: 'r1' })
  assert.equal(verifyRevoke('sekret', { ...p, r: 'r2' }, NOW).ok, false)
  assert.equal(verifyRevoke('other', p, NOW).ok, false)
  assert.equal(verifyRevoke('sekret', p, NOW + 8 * 86_400_000).reason, 'expired')
  assert.equal(verifyRevoke('', p, NOW).ok, false)
})

test('digest lists each auto-approval with its revoke link', () => {
  const m = digestEmail([{ requestId: 'r1', venueName: 'Hairways <Putney>', claimantName: 'Mary', claimantEmail: 'mary@hairwaysputney.co.uk', domain: 'hairwaysputney.co.uk', status: 'approved', revokeUrl: 'https://fn.example/x?r=r1' }], { day: '2026-12-30', adminUrl: 'https://primpy.app/admin/claims' })
  assert.match(m.subject, /1 claim auto-approved/)
  assert.match(m.text, /https:\/\/fn\.example\/x\?r=r1/)
  assert.match(m.html, /Hairways &lt;Putney&gt;/)
})
