// Firestore rules tests for `reviews` (public reads, verified reviews, venue replies, legacy Snip path).
// Needs `@firebase/rules-unit-testing` and `firebase` installed. From the repo root:
//   npx -y firebase-tools@13 emulators:exec --only firestore --project demo-reviews \
//     "node --test rules-test/reviews.rules.test.mjs"
// RULES_FILE overrides the rules path; FIRESTORE_EMULATOR_HOST (set by emulators:exec) the emulator.
import { test, before, after } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, serverTimestamp, deleteField,
} from 'firebase/firestore'

const rulesPath = process.env.RULES_FILE || fileURLToPath(new URL('../firestore.rules', import.meta.url))
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')
let env

const pastAppt = { customerId: 'cust', userId: 'cust', barberId: 'venue', source: 'primpy-web', status: 'scheduled', date: '2025-01-10', time: '10:00' }

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-reviews',
    firestore: { rules: readFileSync(rulesPath, 'utf8'), host, port: Number(port) },
  })
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore()
    await setDoc(doc(db, 'users/venue'), { role: 'barber', shopName: 'Venue' })
    await setDoc(doc(db, 'appointments/past'), pastAppt)
    await setDoc(doc(db, 'appointments/past2'), pastAppt)
    await setDoc(doc(db, 'appointments/done'), { ...pastAppt, date: '2099-01-01', status: 'completed' })
    await setDoc(doc(db, 'appointments/future'), { ...pastAppt, date: '2099-01-01' })
    await setDoc(doc(db, 'appointments/cancelled'), { ...pastAppt, status: 'cancelled' })
    await setDoc(doc(db, 'appointments/noshow'), { ...pastAppt, status: 'no-show' })
    await setDoc(doc(db, 'appointments/other'), { ...pastAppt, customerId: 'cust2', userId: 'cust2' })
    await setDoc(doc(db, 'appointments/snipappt'), { customerId: 'cust', barberId: 'venue', status: 'completed' })
    // An existing verified review and an existing legacy (Snip) review.
    await setDoc(doc(db, 'reviews/existing'), { barberId: 'venue', customerId: 'cust', appointmentId: 'existing', rating: 5, text: 'Lovely', createdAt: new Date() })
    await setDoc(doc(db, 'reviews/legacy1'), { barberId: 'venue', customerId: 'cust', rating: 4, comment: 'Good cut' })
  })
})
after(async () => { await env?.cleanup() })

const cust = () => env.authenticatedContext('cust', { firebase: { sign_in_provider: 'password' } }).firestore()
const venue = () => env.authenticatedContext('venue', { firebase: { sign_in_provider: 'password' } }).firestore()
const stranger = () => env.authenticatedContext('evil', { firebase: { sign_in_provider: 'password' } }).firestore()
const anon = () => env.authenticatedContext('cust', { firebase: { sign_in_provider: 'anonymous' } }).firestore()
const review = (appointmentId, extra = {}) => ({
  barberId: 'venue', customerId: 'cust', userId: 'cust', appointmentId, rating: 5, text: 'Great visit',
  aspects: { clean: 5, value: 4, punct: 0 }, treatment: 'Cut', authorName: 'Sam', barberName: 'Venue',
  createdAt: serverTimestamp(), source: 'primpy-web', ...extra,
})

test('reviews are public', async () => {
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'reviews/existing')))
  await assertSucceeds(getDocs(query(collection(env.unauthenticatedContext().firestore(), 'reviews'), where('barberId', '==', 'venue'))))
  await assertSucceeds(getDoc(doc(stranger(), 'reviews/legacy1')))
})

test('verified review: own past booking succeeds', async () => {
  await assertSucceeds(setDoc(doc(cust(), 'reviews/past'), review('past')))
})

test('verified review: completed booking succeeds even if date is later', async () => {
  await assertSucceeds(setDoc(doc(cust(), 'reviews/done'), review('done', { text: '' })))
})

test('one review per booking (second write fails)', async () => {
  await assertFails(setDoc(doc(cust(), 'reviews/past'), review('past', { rating: 1 })))
})

test('verified review: refused for future / cancelled / no-show / someone else’s booking', async () => {
  await assertFails(setDoc(doc(cust(), 'reviews/future'), review('future')))
  await assertFails(setDoc(doc(cust(), 'reviews/cancelled'), review('cancelled')))
  await assertFails(setDoc(doc(cust(), 'reviews/noshow'), review('noshow')))
  await assertFails(setDoc(doc(cust(), 'reviews/other'), review('other')))
  await assertFails(setDoc(doc(stranger(), 'reviews/past2'), review('past2', { customerId: 'evil', userId: 'evil' })))
})

test('verified review: field validation', async () => {
  const db = cust()
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { rating: 6 })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { rating: 0 })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { rating: 4.5 })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { text: 'x'.repeat(2001) })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { barberId: 'other-venue' })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { appointmentId: 'past' })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { createdAt: new Date('2020-01-01') })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { reply: { text: 'hi', at: serverTimestamp() } })))
  await assertFails(setDoc(doc(db, 'reviews/past2'), review('past2', { aspects: { clean: 9 } })))
  await assertFails(setDoc(doc(anon(), 'reviews/past2'), review('past2')))
})

test('venue may add / edit a reply only', async () => {
  const v = venue()
  await assertSucceeds(updateDoc(doc(v, 'reviews/existing'), { reply: { text: 'Thank you!', at: serverTimestamp() } }))
  await assertSucceeds(updateDoc(doc(v, 'reviews/existing'), { reply: { text: 'Thanks again', at: serverTimestamp() } }))
  await assertFails(updateDoc(doc(v, 'reviews/existing'), { rating: 1, reply: { text: 'x', at: serverTimestamp() } }))
  await assertFails(updateDoc(doc(v, 'reviews/existing'), { text: 'Edited by venue' }))
  await assertFails(updateDoc(doc(v, 'reviews/existing'), { reply: { text: '', at: serverTimestamp() } }))
  await assertFails(updateDoc(doc(v, 'reviews/existing'), { reply: deleteField() }))
  await assertFails(deleteDoc(doc(v, 'reviews/existing')))
})

test('others cannot reply or edit a verified review', async () => {
  await assertFails(updateDoc(doc(stranger(), 'reviews/existing'), { reply: { text: 'Fake', at: serverTimestamp() } }))
  await assertFails(updateDoc(doc(cust(), 'reviews/existing'), { rating: 1 }))
  await assertFails(updateDoc(doc(cust(), 'reviews/existing'), { reply: { text: 'Self', at: serverTimestamp() } }))
})

test('author may delete their verified review; strangers may not', async () => {
  await assertFails(deleteDoc(doc(stranger(), 'reviews/done')))
  await assertSucceeds(deleteDoc(doc(cust(), 'reviews/done')))
})

test('legacy Snip path still works, but cannot pose as verified', async () => {
  const db = cust()
  await assertSucceeds(setDoc(doc(db, 'reviews/snipauto1'), { barberId: 'venue', customerId: 'cust', rating: 4, comment: 'Nice', appointmentId: 'snipappt' }))
  // Borrowing a booking's id as the doc id, or appointmentId == doc id, is refused.
  await assertFails(setDoc(doc(db, 'reviews/snipappt'), { barberId: 'venue', customerId: 'cust', rating: 4 }))
  await assertFails(setDoc(doc(db, 'reviews/fakeid'), { barberId: 'venue', customerId: 'cust', rating: 5, appointmentId: 'fakeid' }))
  await assertFails(setDoc(doc(db, 'reviews/snipauto2'), { barberId: 'venue', rating: 5, source: 'primpy-web' }))
  await assertFails(setDoc(doc(db, 'reviews/snipauto3'), { barberId: 'venue', rating: 5, reply: { text: 'x' } }))
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'reviews/snipauto4'), { barberId: 'venue', rating: 5 }))
})

test('legacy: venue keeps update/delete, but cannot mark a review verified', async () => {
  const v = venue()
  await assertSucceeds(updateDoc(doc(v, 'reviews/legacy1'), { reply: { text: 'Cheers', at: serverTimestamp() } }))
  await assertFails(updateDoc(doc(v, 'reviews/legacy1'), { appointmentId: 'legacy1' }))
  await assertFails(updateDoc(doc(stranger(), 'reviews/legacy1'), { rating: 1 }))
  await assertSucceeds(deleteDoc(doc(v, 'reviews/legacy1')))
})
