// node --test src/utils/venueMove.test.mjs   (Node 22.18+ strips the types)
import test from 'node:test'
import assert from 'node:assert/strict'
import { isPublicVenue, movedVenueId, resolveVenue } from './venueMove.ts'
import {
  buildApproval,
  buildListingClaimedPatch,
  claimedVenueRedirect,
  movedVenueId as serverMovedVenueId,
} from '../../functions/venueClaims.js'
import { buildClaimedProfilePatch } from '../../functions/previewClaim.js'
import { buildListingPatch } from '../../functions/venueListingApi.js'

const NOW = '2026-12-20T10:00:00.000Z'
const listing = { role: 'barber', listingStatus: 'listed', listingCreatedVia: 'primpy_upsertVenueListing', shopName: 'Glow', nameKey: 'glow|e8' }
const claimed = { ...listing, ...buildListingClaimedPatch('owner1', NOW) }
const owner = buildClaimedProfilePatch(listing, 'old1', { role: 'customer' }, NOW)

/** What the app opens for a link, and where the server redirects it (must agree). */
async function open(docs, id) {
  const read = async (x) => docs[x] ?? null
  const app = (await resolveVenue(id, read))?.id ?? null
  const server = await claimedVenueRedirect(id, read)
  assert.equal(server, app === id ? null : app, 'app and server must agree')
  return app
}

test('an old link opens the owner\'s page, with the owner\'s data, once the claim completes', async () => {
  const docs = { old1: claimed, owner1: { ...owner, shopName: 'Glow (new name)' } }
  assert.equal(await open(docs, 'old1'), 'owner1')
  assert.equal(await open(docs, 'owner1'), 'owner1')
  assert.equal((await resolveVenue('old1', async (x) => docs[x])).data.shopName, 'Glow (new name)')
})

test('a claimed private preview\'s old id also opens the owner\'s page', async () => {
  const old = { role: 'barber_preview_claimed', listingStatus: 'claimed', claimed: true, claimedBy: 'owner1' }
  assert.equal(await open({ old1: old, owner1: owner }, 'old1'), 'owner1')
})

test('a pending or approved claim redirects nobody', async () => {
  const { venuePatch } = buildApproval({ requestId: 'r1', rawToken: 'tok', reviewerUid: 'admin1' })
  assert.equal(await open({ old1: listing, owner1: owner }, 'old1'), 'old1')
  assert.equal(await open({ old1: { ...listing, ...venuePatch }, owner1: owner }, 'old1'), 'old1')
})

test('a claimed listing the listing API wrote to again still opens the owner\'s page, and isn\'t listed twice', async () => {
  for (const status of ['listed', 'unlisted', 'preview']) {
    const { patch } = buildListingPatch({ status, name: 'Glow' }, claimed, NOW)
    const again = { ...claimed, ...patch }
    assert.equal(await open({ old1: again, owner1: owner }, 'old1'), 'owner1', status)
    assert.equal(isPublicVenue('old1', again), false, status)
  }
})

test('private, unlisted, missing and non-venue pages are never opened or revealed', async () => {
  const hidden = [
    { ...listing, role: 'barber_preview', listingStatus: 'preview' },
    { ...listing, listingStatus: 'preview' },
    { ...listing, role: 'barber_unlisted', listingStatus: 'unlisted' },
    { role: 'customer', displayName: 'Someone' },
    undefined,
  ]
  for (const d of hidden) {
    assert.equal(await open({ old1: d }, 'old1'), null)
    assert.equal(await open({ old1: claimed, owner1: d }, 'old1'), null)
  }
})

test('claims that point in a circle stop', async () => {
  assert.equal(await open({ a: { ...claimed, claimedBy: 'b' }, b: { ...claimed, claimedBy: 'a' } }, 'a'), null)
  assert.equal(await open({ a: { ...listing, claimedBy: 'a' } }, 'a'), 'a')
})

test('app and server read claimedBy the same way; bad ids are refused', async () => {
  for (const v of [undefined, null, '', 'x', 'self', 5, true]) {
    assert.equal(movedVenueId('self', { claimedBy: v }), serverMovedVenueId('self', { claimedBy: v }))
  }
  for (const id of [undefined, '', 'a/b', '../x', ['a']]) {
    assert.equal(await claimedVenueRedirect(id, async () => assert.fail('must not read')), null)
  }
})
