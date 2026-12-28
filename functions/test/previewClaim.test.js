import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PREVIEW_TTL_MS,
  buildClaimedProfilePatch,
  generatePreviewToken,
  hashPreviewToken,
  previewClaimState,
  sanitizePreviewVenue,
  verifyPreviewToken,
} from '../previewClaim.js'
import { buildListingPatch, validateListingInput } from '../venueListingApi.js'

const NOW = Date.UTC(2026, 11, 11, 10, 0, 0)

test('preview token generation and constant-time verification', () => {
  const token = generatePreviewToken()
  assert.ok(token.length >= 24)
  const hash = hashPreviewToken(token)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(verifyPreviewToken(token, hash), true)
  assert.equal(verifyPreviewToken(`${token}x`, hash), false)
  assert.equal(verifyPreviewToken('', hash), false)
  assert.equal(verifyPreviewToken(token, 'not-a-hash'), false)
})

test('previewClaimState validates active, invalid, expired, and claimed previews', () => {
  const token = generatePreviewToken()
  const doc = {
    role: 'barber_preview',
    listingStatus: 'preview',
    claimed: false,
    claimTokenHash: hashPreviewToken(token),
    claimExpiresAt: new Date(NOW + PREVIEW_TTL_MS).toISOString(),
  }

  assert.equal(previewClaimState(doc, token, NOW).ok, true)
  assert.equal(previewClaimState(doc, 'wrong-token', NOW).reason, 'invalid-token')
  assert.equal(previewClaimState(doc, token, NOW + PREVIEW_TTL_MS + 1).reason, 'expired')
  assert.equal(previewClaimState({ ...doc, claimed: true, claimedBy: 'u1' }, token, NOW).reason, 'already-claimed')
  assert.equal(previewClaimState(null, token, NOW).reason, 'not-found')
})

test('sanitizePreviewVenue strips claimTokenHash and keeps public venue fields', () => {
  const safe = sanitizePreviewVenue({
    shopName: 'The Glow Room',
    bio: 'Facial studio',
    barberServices: [{ id: 'svc-1', name: 'HydraFacial', price: '£95', duration: '60 min' }],
    claimTokenHash: 'secret-hash',
    listingSource: 'ops-outreach',
  })
  assert.equal(safe.shopName, 'The Glow Room')
  assert.equal(safe.barberServices.length, 1)
  assert.equal('claimTokenHash' in safe, false)
  assert.equal('listingSource' in safe, false)
})

test('buildClaimedProfilePatch carries the pay-at-salon-only setting onto the claimed account', () => {
  const patch = buildClaimedProfilePatch({ shopName: 'A', payAtSalonOnly: true }, 'prev_1', {}, '2026-12-11T10:00:00.000Z')
  assert.equal(patch.payAtSalonOnly, true)
})

test('buildClaimedProfilePatch promotes preview listing to live barber profile', () => {
  const patch = buildClaimedProfilePatch(
    {
      shopName: 'The Glow Room',
      bio: 'Facial studio',
      barberServices: [{ id: 'svc-1', name: 'Facial', price: '£60', duration: '45 min' }],
      barberAddressLine1: '10 High St',
      barberAddressCity: 'London',
    },
    'prev_123',
    { role: 'customer', displayName: 'Alex' },
    '2026-12-11T10:00:00.000Z',
  )
  assert.equal(patch.role, 'barber')
  assert.equal(patch.listingStatus, 'listed')
  assert.equal(patch.claimed, true)
  assert.equal(patch.claimedFromPreviewId, 'prev_123')
  assert.equal(patch.shopName, 'The Glow Room')
  assert.equal(patch.barberServices.length, 1)
  assert.equal('displayName' in patch, false) // keeps existing user's displayName
})

test('venueListingApi supports status: "preview" and hides preview from live role', () => {
  const res = validateListingInput({
    status: 'preview',
    name: 'The Glow Room',
    addressLine1: '10 High St',
    city: 'London',
    postcode: 'SW1A 1AA',
    email: 'hello@glowroom.co.uk',
    treatments: [{ name: 'Facial', duration: 45, price: 65 }],
  })
  assert.equal(res.ok, true)
  assert.equal(res.value.status, 'preview')

  const { patch } = buildListingPatch(res.value, null, '2026-12-11T10:00:00.000Z')
  assert.equal(patch.role, 'barber_preview')
  assert.equal(patch.listingStatus, 'preview')
  assert.equal(patch.claimed, false)
  assert.equal(patch.barberServices.length, 1)
})
