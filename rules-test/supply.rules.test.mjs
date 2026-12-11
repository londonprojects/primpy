// SUPPLY agent: venue_suggestions + venue_claim_requests rules.
// npx -y firebase-tools@13 emulators:exec --only firestore "node --test rules-test/supply.rules.test.mjs"
import test from 'node:test'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { doc, setDoc, addDoc, collection, getDoc, getDocs, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore'

const env = await initializeTestEnvironment({
  projectId: 'demo-supply',
  firestore: {
    rules: readFileSync(fileURLToPath(new URL('../firestore.rules', import.meta.url)), 'utf8'),
    host: (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')[0],
    port: Number((process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')[1]),
  },
})

await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore()
  await setDoc(doc(db, 'users/imported'), { role: 'barber', shopName: 'Glow', listingCreatedVia: 'primpy_upsertVenueListing', listingStatus: 'listed' })
  await setDoc(doc(db, 'users/owned'), { role: 'barber', shopName: 'Owned' })
  await setDoc(doc(db, 'users/claimed'), { role: 'barber', shopName: 'Claimed', listingCreatedVia: 'primpy_upsertVenueListing', claimed: true })
  await setDoc(doc(db, 'users/boss'), { role: 'customer' })
  await setDoc(doc(db, 'users/venueadmin'), { role: 'admin' })
  await setDoc(doc(db, 'venue_claim_requests/existing'), { venueId: 'imported', status: 'pending' })
  await setDoc(doc(db, 'venue_suggestions/existing'), { venueName: 'X' })
})

const anon = env.unauthenticatedContext().firestore()
const guest = env.authenticatedContext('guest1', { firebase: { sign_in_provider: 'anonymous' } }).firestore()
const user = env.authenticatedContext('u1').firestore()
const admin = env.authenticatedContext('boss', { admin: true }).firestore()
// role 'admin' on the users doc is a venue role (owner-writable) and must NOT grant team access
const roleAdmin = env.authenticatedContext('venueadmin').firestore()

const sugg = (extra = {}) => ({ citySlug: 'manchester', venueName: 'Nail Haus', area: 'Ancoats', link: 'https://instagram.com/nailhaus', email: 'me@example.com', note: 'Best gels', createdAt: serverTimestamp(), source: 'primpy-web', ...extra })
const claimReq = (extra = {}) => ({ venueId: 'imported', venueName: 'Glow', claimantName: 'Sam Owner', claimantEmail: 'sam@glow.co.uk', claimantPhone: '07700 900000', role: 'owner', message: 'I own it', status: 'pending', createdAt: serverTimestamp(), ...extra })

test('venue_suggestions: create-only, validated', async () => {
  await assertSucceeds(addDoc(collection(anon, 'venue_suggestions'), sugg()))
  await assertSucceeds(addDoc(collection(guest, 'venue_suggestions'), sugg({ uid: 'guest1' })))
  await assertSucceeds(addDoc(collection(user, 'venue_suggestions'), { citySlug: 'leeds', venueName: 'Brow Co', createdAt: serverTimestamp(), source: 'primpy-web', uid: 'u1' }))
  await assertFails(addDoc(collection(user, 'venue_suggestions'), sugg({ uid: 'someone-else' })))
  await assertFails(addDoc(collection(user, 'venue_suggestions'), sugg())) // signed in must say who
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ uid: 'u1' })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ venueName: 'x' })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ venueName: 'x'.repeat(121) })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ email: 'not-an-email' })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ citySlug: 'Manchester!' })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ extra: 1 })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ createdAt: new Date(2020, 1, 1) })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ source: 'bot' })))
  await assertFails(addDoc(collection(anon, 'venue_suggestions'), sugg({ note: 'x'.repeat(501) })))
  await assertFails(getDoc(doc(admin, 'venue_suggestions/existing')))
  await assertFails(getDocs(collection(user, 'venue_suggestions')))
  await assertFails(updateDoc(doc(user, 'venue_suggestions/existing'), { venueName: 'Y' }))
  await assertFails(deleteDoc(doc(admin, 'venue_suggestions/existing')))
})

test('venue_claim_requests: create-only for unclaimed imported listings; admins read', async () => {
  await assertSucceeds(addDoc(collection(anon, 'venue_claim_requests'), claimReq()))
  await assertSucceeds(addDoc(collection(user, 'venue_claim_requests'), claimReq({ uid: 'u1' })))
  await assertFails(addDoc(collection(user, 'venue_claim_requests'), claimReq({ uid: 'u2' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ venueId: 'owned' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ venueId: 'claimed' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ venueId: 'missing' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ status: 'approved' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ role: 'ceo' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ claimantEmail: 'nope' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ ownerClaimTokenHash: 'x' })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ message: 'x'.repeat(1001) })))
  await assertFails(addDoc(collection(anon, 'venue_claim_requests'), claimReq({ venueId: 'a/b' })))
  await assertFails(getDoc(doc(user, 'venue_claim_requests/existing')))
  await assertFails(getDoc(doc(anon, 'venue_claim_requests/existing')))
  await assertSucceeds(getDoc(doc(admin, 'venue_claim_requests/existing')))
  await assertSucceeds(getDocs(collection(admin, 'venue_claim_requests')))
  await assertFails(getDoc(doc(roleAdmin, 'venue_claim_requests/existing')))
  await assertFails(getDocs(collection(roleAdmin, 'venue_claim_requests')))
  await assertFails(updateDoc(doc(admin, 'venue_claim_requests/existing'), { status: 'approved' }))
  await assertFails(updateDoc(doc(user, 'venue_claim_requests/existing'), { status: 'approved' }))
  await assertFails(deleteDoc(doc(admin, 'venue_claim_requests/existing')))
})

test.after(async () => {
  await env.cleanup()
})
