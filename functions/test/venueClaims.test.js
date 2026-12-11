import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLAIM_LINK_TTL_MS,
  buildApproval,
  buildListingClaimedPatch,
  buildRejection,
  claimLinkEmail,
  claimUrl,
  isClaimableListing,
  listedClaimState,
  parseClaimInput,
  parseReviewInput,
  reviewState,
} from '../venueClaims.js'
import { generatePreviewToken } from '../previewClaim.js'
import { buildListingPatch, validateListingInput } from '../venueListingApi.js'

const NOW = Date.UTC(2026, 11, 11, 10, 0, 0)

function importedListing() {
  const res = validateListingInput({
    name: 'The Glow Room',
    addressLine1: '10 High St',
    city: 'Manchester',
    postcode: 'M1 1AA',
    email: 'hello@glowroom.co.uk',
    treatments: [{ name: 'Facial', duration: 45, price: 65 }],
  })
  assert.equal(res.ok, true)
  return buildListingPatch(res.value, null, '2026-12-01T10:00:00.000Z').patch
}

test('listing API "listed" docs are claimable; owned, preview and claimed docs are not', () => {
  const doc = importedListing()
  assert.equal(isClaimableListing(doc), true)
  assert.equal(isClaimableListing({ ...doc, claimed: true }), false)
  assert.equal(isClaimableListing({ ...doc, claimedBy: 'u1' }), false)
  assert.equal(isClaimableListing({ ...doc, role: 'barber_preview', listingStatus: 'preview' }), false)
  assert.equal(isClaimableListing({ role: 'barber', shopName: 'Owner-made venue' }), false)
  assert.equal(isClaimableListing(null), false)
})

test('parseReviewInput / parseClaimInput validate ids and decisions', () => {
  assert.equal(parseReviewInput({ requestId: 'abc', decision: 'approve' }).ok, true)
  assert.equal(parseReviewInput({ requestId: 'a/b', decision: 'approve' }).ok, false)
  assert.equal(parseReviewInput({ requestId: 'abc', decision: 'maybe' }).ok, false)
  assert.equal(parseReviewInput({ requestId: 'abc', decision: 'reject', note: 'x'.repeat(900) }).value.note.length, 500)
  assert.equal(parseClaimInput({ venueId: 'v1', token: 't' }).ok, true)
  assert.equal(parseClaimInput({ venueId: '../x', token: 't' }).ok, false)
  assert.equal(parseClaimInput({ venueId: 'v1' }).ok, false)
})

test('reviewState: approve needs a pending/approved request and a claimable listing', () => {
  const venue = importedListing()
  assert.equal(reviewState({ status: 'pending' }, venue, 'approve').ok, true)
  assert.equal(reviewState({ status: 'approved' }, venue, 'approve').ok, true) // re-issue
  assert.equal(reviewState({ status: 'claimed' }, venue, 'approve').ok, false)
  assert.equal(reviewState({ status: 'rejected' }, venue, 'reject').ok, false)
  assert.equal(reviewState({ status: 'pending' }, { ...venue, claimed: true }, 'approve').ok, false)
  assert.equal(reviewState({ status: 'pending' }, { ...venue, claimed: true }, 'reject').ok, true)
  assert.equal(reviewState(null, venue, 'approve').ok, false)
})

test('approval stores only a hash; the link verifies for the claimant email only, until expiry', () => {
  const token = generatePreviewToken()
  const { venuePatch, requestPatch, expiresAt } = buildApproval({ requestId: 'req1', rawToken: token, reviewerUid: 'admin1', nowMs: NOW })
  assert.equal(JSON.stringify(venuePatch).includes(token), false)
  assert.match(venuePatch.ownerClaimTokenHash, /^[0-9a-f]{64}$/)
  assert.equal(requestPatch.status, 'approved')
  assert.equal(Date.parse(expiresAt), NOW + CLAIM_LINK_TTL_MS)

  const venue = { ...importedListing(), ...venuePatch }
  const request = { venueId: 'v1', status: 'approved', claimantEmail: 'Owner@GlowRoom.co.uk' }
  const who = { uid: 'u1', email: 'owner@glowroom.co.uk' }

  assert.equal(listedClaimState('v1', venue, request, token, who, NOW).ok, true)
  assert.equal(listedClaimState('v1', venue, request, 'nope', who, NOW).reason, 'invalid-token')
  assert.equal(listedClaimState('v1', venue, request, token, { uid: 'u2', email: 'other@x.com' }, NOW).reason, 'wrong-account')
  assert.equal(listedClaimState('v1', venue, request, token, who, NOW + CLAIM_LINK_TTL_MS + 1).reason, 'expired')
  assert.equal(listedClaimState('v2', venue, request, token, who, NOW).reason, 'not-found')
  assert.equal(listedClaimState('v1', venue, { ...request, status: 'pending' }, token, who, NOW).reason, 'not-found')
  assert.equal(listedClaimState('v1', { ...venue, claimed: true, claimedBy: 'u1' }, request, token, who, NOW).reason, 'already-yours')
  assert.equal(listedClaimState('v1', { ...venue, claimed: true, claimedBy: 'u9' }, request, token, who, NOW).reason, 'already-claimed')
  assert.equal(listedClaimState('v1', importedListing(), request, token, who, NOW).reason, 'not-found') // no link issued
})

test('claimed listing is hidden and points at the owner; rejection and email helpers', () => {
  const p = buildListingClaimedPatch('u1', '2026-12-11T10:00:00.000Z')
  assert.equal(p.listingStatus, 'claimed')
  assert.equal(p.claimedBy, 'u1')
  assert.notEqual(p.role, 'barber')
  assert.equal(buildRejection({ reviewerUid: 'a', nowMs: NOW }).status, 'rejected')
  const url = claimUrl('https://primpy.app/', 'v1', 'a+b')
  assert.equal(url, 'https://primpy.app/claim/v1?token=a%2Bb')
  const mail = claimLinkEmail({ venueName: 'A <b>', claimantName: 'Sam', url, expiresAt: NOW })
  assert.ok(mail.text.includes(url))
  assert.ok(mail.html.includes('A &lt;b&gt;'))
})
