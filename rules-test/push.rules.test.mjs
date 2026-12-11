// Agent APP: push tokens live on the user's own doc (users/{uid}.pushTokens, .marketingPush). No rules change was
// needed (users are owner-write already); this pins that behaviour down. Run:
// npx -y firebase-tools@13 emulators:exec --only firestore --project demo-push "node --test rules-test/push.rules.test.mjs"
// (needs a firestore emulator entry in firebase.json, or --config pointing at one)
import test from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { doc, setDoc, updateDoc, deleteField } from 'firebase/firestore';

const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const env = await initializeTestEnvironment({
  projectId: 'demo-push',
  firestore: { rules: readFileSync(process.env.RULES_FILE || fileURLToPath(new URL('../firestore.rules', import.meta.url)), 'utf8'), host, port: Number(port) },
});
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'users/cust'), { role: 'customer', displayName: 'C' });
  await setDoc(doc(db, 'users/venue'), { role: 'barber' });
  await setDoc(doc(db, 'appointments/x'), { customerId: 'cust', userId: 'cust', barberId: 'venue', source: 'primpy-web', status: 'scheduled', date: '2026-11-05', time: '10:00' });
});
const me = env.authenticatedContext('cust').firestore();
const other = env.authenticatedContext('evil').firestore();
const token = { token: 'fcm-abc', platform: 'web', updatedAt: new Date() };

test.after(() => env.cleanup());

test('a user can add, refresh and remove their own push tokens and marketing opt-in', async () => {
  await assertSucceeds(setDoc(doc(me, 'users/cust'), { pushTokens: { t1: token } }, { merge: true }));
  await assertSucceeds(setDoc(doc(me, 'users/cust'), { marketingPush: true }, { merge: true }));
  await assertSucceeds(updateDoc(doc(me, 'users/cust'), { 'pushTokens.t1': deleteField() }));
});

test('nobody else can write a user’s push tokens or opt them in', async () => {
  await assertFails(setDoc(doc(other, 'users/cust'), { pushTokens: { t2: token } }, { merge: true }));
  await assertFails(updateDoc(doc(other, 'users/cust'), { marketingPush: true }));
});

test('signed-out clients cannot write tokens', async () => {
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'users/cust'), { pushTokens: { t3: token } }, { merge: true }));
});

test('customers cannot touch reminder flags on Primpy bookings (server-only)', async () => {
  await assertFails(updateDoc(doc(me, 'appointments/x'), { remindersSent: { day: '2026-11-05T10:00' } }));
});

test('push send log is server-only', async () => {
  await assertFails(setDoc(doc(me, 'primpyPushLog/v_2026-11-05_1000'), { venueId: 'venue' }));
});
