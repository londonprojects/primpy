// Agent APP: push devices + opt-ins live in users/{uid}/private/push (owner-only; users/{uid} itself is readable
// by any signed-in user). Run from the repo root (needs a firestore emulator entry in firebase.json, or --config):
//   npx -y firebase-tools@13 emulators:exec --only firestore --project demo-push "node --test rules-test/push.rules.test.mjs"
// RULES_FILE overrides the rules path; FIRESTORE_EMULATOR_HOST (set by emulators:exec) the emulator.
import test from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { doc, getDoc, setDoc, updateDoc, deleteField } from 'firebase/firestore';

const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const env = await initializeTestEnvironment({
  projectId: 'demo-push',
  firestore: { rules: readFileSync(process.env.RULES_FILE || fileURLToPath(new URL('../firestore.rules', import.meta.url)), 'utf8'), host, port: Number(port) },
});
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'users/cust'), { role: 'customer', displayName: 'C' });
  await setDoc(doc(db, 'users/venue'), { role: 'barber' });
  await setDoc(doc(db, 'users/other/private/push'), { pushTokens: { a: { token: 'secret' } } });
  await setDoc(doc(db, 'appointments/x'), { customerId: 'cust', userId: 'cust', barberId: 'venue', source: 'primpy-web', status: 'scheduled', date: '2026-11-05', time: '10:00' });
});
const me = env.authenticatedContext('cust').firestore();
const other = env.authenticatedContext('evil').firestore();
const token = { token: 'fcm-abc', platform: 'web', updatedAt: new Date() };
const mine = (db) => doc(db, 'users/cust/private/push');

test.after(() => env.cleanup());

test('a user can add, read, refresh and remove their own push tokens and marketing opt-in', async () => {
  await assertSucceeds(setDoc(mine(me), { pushTokens: { t1: token } }, { merge: true }));
  await assertSucceeds(setDoc(mine(me), { marketingPush: true }, { merge: true }));
  await assertSucceeds(getDoc(mine(me)));
  await assertSucceeds(updateDoc(mine(me), { 'pushTokens.t1': deleteField() }));
});

test('push docs are private: no one else can read or write them', async () => {
  await assertFails(getDoc(doc(me, 'users/other/private/push')));
  await assertFails(getDoc(mine(other)));
  await assertFails(setDoc(mine(other), { pushTokens: { t2: token } }, { merge: true }));
  await assertFails(setDoc(mine(other), { marketingPush: true }, { merge: true }));
  await assertFails(setDoc(mine(env.unauthenticatedContext().firestore()), { pushTokens: { t3: token } }));
});

test('only the expected fields and types', async () => {
  await assertFails(setDoc(mine(me), { role: 'admin' }, { merge: true }));
  await assertFails(setDoc(mine(me), { marketingPush: 'yes' }, { merge: true }));
  await assertFails(setDoc(mine(me), { pushTokens: 'x' }, { merge: true }));
  await assertFails(setDoc(doc(me, 'users/cust/private/other'), { a: 1 }));
});

test('customers cannot touch reminder flags on Primpy bookings (server-only)', async () => {
  await assertFails(updateDoc(doc(me, 'appointments/x'), { remindersSent: { day: '2026-11-05T10:00' } }));
});

test('push send log is server-only', async () => {
  await assertFails(setDoc(doc(me, 'primpyPushLog/v_2026-11-05_1000'), { venueId: 'venue' }));
});
