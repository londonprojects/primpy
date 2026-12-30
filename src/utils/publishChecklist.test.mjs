// node --test src/utils/publishChecklist.test.mjs   (Node 22.18+ strips the types)
// Outreach previews are never public: not before a claim (server-only collection), not after a
// claim (unpublished draft), only once the owner publishes. And the app's checklist matches the server's.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { publishChecklist as appChecklist, unpricedTreatments } from './publishChecklist.ts'
import { isPublicVenue } from './venueMove.ts'
import {
  OUTREACH_COLLECTION,
  buildOutreachClaimPatch,
  buildPublishPatch,
  publishChecklist as serverChecklist,
} from '../../functions/outreachPreviews.js'
import { claimedVenueRedirect } from '../../functions/venueClaims.js'

const NOW = '2026-12-30T10:00:00.000Z'
const preview = {
  status: 'preview',
  shopName: 'Glow',
  barberAddressLine1: '12 Upper St',
  barberServices: [{ id: 'svc-0', name: 'Gel manicure', price: 32, duration: null }],
  outreachEmail: 'o@glow.example',
  claimTokenHash: 'a'.repeat(64),
}

test('previews are not public: no client rule reaches outreach_previews (the catch-all denies it)', () => {
  for (const file of ['../../firestore.rules', '../../firestore.rules.live-backup-2026-11-01']) {
    const rules = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.ok(!rules.includes(OUTREACH_COLLECTION), `${file} must not open ${OUTREACH_COLLECTION}`)
    assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/)
  }
})

test('previews are not public: a claimed but unpublished venue is hidden from every list and page', async () => {
  const draft = buildOutreachClaimPatch(preview, 'op_x', { role: 'customer' }, NOW, 'o@glow.example')
  assert.equal(isPublicVenue('u1', draft), false)
  // The Worker's old-link redirect never points at it either (it only ever answers public pages).
  const read = (live) => async (id) => (id === 'old1' ? { role: 'barber', claimedBy: 'u1' } : live)
  assert.equal(await claimedVenueRedirect('old1', read(draft)), null)
  const live = { ...draft, ...buildPublishPatch(NOW) }
  assert.equal(isPublicVenue('u1', live), true)
  assert.equal(await claimedVenueRedirect('old1', read(live)), 'u1')
})

test('app and server checklists agree', () => {
  const draft = buildOutreachClaimPatch(preview, 'op_x', {}, NOW)
  const cases = [
    draft,
    { ...draft, detailsConfirmedAt: NOW },
    { ...draft, detailsConfirmedAt: NOW, barberLogoDataUrl: 'data:x' },
    { ...draft, detailsConfirmedAt: NOW, photos: ['https://x/y.jpg'], pricesConfirmedAt: NOW },
    { ...draft, detailsConfirmedAt: NOW, logoUrl: 'https://x', pricesConfirmedAt: NOW, barberServices: [{ name: 'Gel', price: 30, duration: 45 }] },
    { ...draft, ...buildPublishPatch(NOW) },
    { role: 'barber', shopName: 'Old venue' }, // not from outreach: already public
    {},
  ]
  for (const c of cases) assert.deepEqual(appChecklist(c), serverChecklist(c))
  assert.deepEqual(unpricedTreatments(draft), ['Gel manicure'])
})
