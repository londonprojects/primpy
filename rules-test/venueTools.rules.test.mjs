// VENUETOOLS: a venue edits its own opening hours and time off on its `users` doc; nobody else can.
// No rule change was needed (users/{uid} is already owner-write). Run:
//   npx -y firebase-tools@13 emulators:exec --only firestore "node --test rules-test/venueTools.rules.test.mjs"
import test from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { doc, setDoc, updateDoc, getDocs, query, collection, where } from 'firebase/firestore';

// emulators:exec sets FIRESTORE_EMULATOR_HOST; default to the usual port.
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const env = await initializeTestEnvironment({
  projectId: 'demo-venuetools',
  firestore: { rules: readFileSync(fileURLToPath(new URL('../firestore.rules', import.meta.url)), 'utf8'), host, port: Number(port) },
});
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'users/venue'), { role: 'barber', shopName: 'V' });
  await setDoc(doc(db, 'users/other'), { role: 'barber', shopName: 'O' });
  await setDoc(doc(db, 'appointments/a1'), { customerId: 'cust', barberId: 'venue', status: 'scheduled', date: '2026-11-05', time: '10:00' });
  await setDoc(doc(db, 'appointments/a2'), { customerId: 'cust', barberId: 'other', status: 'scheduled', date: '2026-11-05', time: '10:00' });
});
const venue = env.authenticatedContext('venue').firestore();
const other = env.authenticatedContext('other').firestore();
const hours = { monday: '09:00-18:00', tuesday: '09:00-18:00', wednesday: 'closed', thursday: '10:00-20:00', friday: '09:00-18:00', saturday: '10:00-16:00', sunday: 'closed' };
const timeOff = [{ start: '2026-12-24T00:00', end: '2026-12-27T00:00', reason: 'Christmas' }];

test.after(() => env.cleanup());

test('venue writes its own opening hours and time off', async () => {
  await assertSucceeds(updateDoc(doc(venue, 'users/venue'), { openingHours: hours, timeOff }));
});
test('another venue cannot write them', async () => {
  await assertFails(updateDoc(doc(other, 'users/venue'), { timeOff: [] }));
  await assertFails(setDoc(doc(other, 'users/venue'), { openingHours: hours }, { merge: true }));
});
test('venue reads only its own bookings (calendar, clients, insights)', async () => {
  await assertSucceeds(getDocs(query(collection(venue, 'appointments'), where('barberId', '==', 'venue'))));
  await assertFails(getDocs(query(collection(venue, 'appointments'), where('barberId', '==', 'other'))));
});
test('venue can cancel / mark no-show on its booking', async () => {
  await assertSucceeds(updateDoc(doc(venue, 'appointments/a1'), { status: 'no-show' }));
  await assertSucceeds(updateDoc(doc(venue, 'appointments/a1'), { status: 'cancelled' }));
  await assertFails(updateDoc(doc(venue, 'appointments/a2'), { status: 'cancelled' }));
});
