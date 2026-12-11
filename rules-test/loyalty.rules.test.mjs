// Firestore rules tests for Primpy Rewards / Refer a friend (agent LOYALTY): ledger + summary are
// owner-readable and server-written only; referral codes / referrals are server only.
// Needs `@firebase/rules-unit-testing` and `firebase` installed. From the repo root:
//   npx -y firebase-tools@13 emulators:exec --only firestore --project demo-loyalty \
//     "node --test rules-test/loyalty.rules.test.mjs"
// RULES_FILE overrides the rules path; FIRESTORE_EMULATOR_HOST (set by emulators:exec) the emulator.
import { test, before, after } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where } from 'firebase/firestore'

const rulesPath = process.env.RULES_FILE || fileURLToPath(new URL('../firestore.rules', import.meta.url))
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')
let env

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-loyalty',
    firestore: { rules: readFileSync(rulesPath, 'utf8'), host, port: Number(port) },
  })
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore()
    await setDoc(doc(db, 'users/cust'), { role: 'customer', displayName: 'C' })
    await setDoc(doc(db, 'loyalty_accounts/cust'), { points: 45, creditPence: 0, referralCode: 'ABCD23' })
    await setDoc(doc(db, 'loyalty_accounts/other'), { points: 900 })
    await setDoc(doc(db, 'loyalty_ledger/a1_earn'), { userId: 'cust', type: 'earn', points: 45, appointmentId: 'a1' })
    await setDoc(doc(db, 'loyalty_ledger/a2_earn'), { userId: 'other', type: 'earn', points: 900, appointmentId: 'a2' })
    await setDoc(doc(db, 'loyalty_referral_codes/ABCD23'), { uid: 'cust' })
    await setDoc(doc(db, 'loyalty_referrals/cust'), { referrerId: 'other', status: 'pending' })
  })
})
after(async () => { await env?.cleanup() })

const as = (uid) => env.authenticatedContext(uid).firestore()
const anon = () => env.unauthenticatedContext().firestore()

test('summary: owner reads, nobody else does', async () => {
  await assertSucceeds(getDoc(doc(as('cust'), 'loyalty_accounts/cust')))
  await assertFails(getDoc(doc(as('cust'), 'loyalty_accounts/other')))
  await assertFails(getDoc(doc(anon(), 'loyalty_accounts/cust')))
})

test('summary: no client writes, even by the owner', async () => {
  const db = as('cust')
  await assertFails(updateDoc(doc(db, 'loyalty_accounts/cust'), { points: 99999 }))
  await assertFails(setDoc(doc(db, 'loyalty_accounts/cust'), { points: 99999 }))
  await assertFails(setDoc(doc(as('newbie'), 'loyalty_accounts/newbie'), { points: 1, creditPence: 500 }))
  await assertFails(deleteDoc(doc(db, 'loyalty_accounts/cust')))
})

test('ledger: own entries readable (get + query), others not', async () => {
  const db = as('cust')
  await assertSucceeds(getDoc(doc(db, 'loyalty_ledger/a1_earn')))
  await assertFails(getDoc(doc(db, 'loyalty_ledger/a2_earn')))
  await assertSucceeds(getDocs(query(collection(db, 'loyalty_ledger'), where('userId', '==', 'cust'))))
  await assertFails(getDocs(collection(db, 'loyalty_ledger')))
  await assertFails(getDoc(doc(anon(), 'loyalty_ledger/a1_earn')))
})

test('ledger: no client creates, edits or deletes', async () => {
  const db = as('cust')
  await assertFails(setDoc(doc(db, 'loyalty_ledger/x_earn'), { userId: 'cust', type: 'earn', points: 5000 }))
  await assertFails(updateDoc(doc(db, 'loyalty_ledger/a1_earn'), { points: 5000 }))
  await assertFails(deleteDoc(doc(db, 'loyalty_ledger/a1_earn')))
})

test('referral codes and referrals are server only', async () => {
  const db = as('cust')
  await assertFails(getDoc(doc(db, 'loyalty_referral_codes/ABCD23')))
  await assertFails(setDoc(doc(db, 'loyalty_referral_codes/ZZZZ22'), { uid: 'cust' }))
  await assertFails(getDoc(doc(db, 'loyalty_referrals/cust')))
  await assertFails(setDoc(doc(as('newbie'), 'loyalty_referrals/newbie'), { referrerId: 'cust', status: 'pending' }))
})

test('users docs unchanged: owner can still write their profile (Snip compatibility)', async () => {
  await assertSucceeds(setDoc(doc(as('cust'), 'users/cust'), { role: 'customer', displayName: 'C2' }))
  await assertSucceeds(updateDoc(doc(as('cust'), 'users/cust'), { phone: '07000' }))
})
