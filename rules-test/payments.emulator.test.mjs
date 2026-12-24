// End-to-end check of Primpy card payments on the Firebase emulators against Stripe TEST mode:
// hold → book → capture, two people paying for one slot, early/late cancellation refunds,
// the webhook backstop for a closed tab, saved cards, and the "payments off" switch.
//
// Needs `firebase`, `firebase-admin` and `firebase-tools`, a Stripe TEST secret key, and:
//   functions/.secret.local   PRIMPY_RESEND_API_KEY=none
//                             PRIMPY_STRIPE_SECRET_KEY=sk_test_…
//                             PRIMPY_STRIPE_WEBHOOK_SECRET=whsec_e2e_local
//   functions/.env.local      PRIMPY_PAYMENTS_ENABLED=true
// Then, from the repo root (STRIPE_SECRET_KEY = the same sk_test_ key, used by this script to
// confirm test cards the way Stripe.js would):
//   STRIPE_SECRET_KEY=sk_test_… npx firebase-tools emulators:exec --only auth,functions,firestore --project demo-p \
//     "node rules-test/payments.emulator.test.mjs"
// Creates a few test-mode customers / PaymentIntents / refunds in that Stripe account.
import { initializeApp } from 'firebase/app'
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } from 'firebase/auth'
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions'
import { initializeApp as adminInit } from 'firebase-admin/app'
import { getFirestore as adminFs } from 'firebase-admin/firestore'
import Stripe from '../functions/node_modules/stripe/esm/stripe.esm.node.js'

const KEY = process.env.STRIPE_SECRET_KEY || ''
if (!/^sk_test_/.test(KEY)) throw new Error('Set STRIPE_SECRET_KEY to a Stripe TEST key (sk_test_…)')
const stripe = new Stripe(KEY, { httpClient: Stripe.createFetchHttpClient() })
const WHSEC = process.env.PRIMPY_STRIPE_WEBHOOK_SECRET || 'whsec_e2e_local'

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
adminInit({ projectId: 'demo-p' })
const adb = adminFs()
const results = []
const check = (name, ok, extra = '') => results.push(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`)
const code = async (p) => { try { await p; return 'ok' } catch (e) { return `${e.code}: ${e.message}` } }

// Bookable London dates, never a Sunday: one 3 days out, one tomorrow (inside the 24h window later today).
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }
const date = day(3)
await adb.doc('users/venue1').set({
  role: 'barber', shopName: 'Belle', depositPercent: 20, cancellationHours: 24,
  barberServices: [{ id: 'cut', name: 'Cut', price: '£45', duration: '1 hr' }, { id: 'tint', name: 'Tint', price: 15, duration: 30 }],
})

const mkClient = async (name) => {
  const app = initializeApp({ apiKey: 'demo', projectId: 'demo-p' }, name)
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
  const fns = getFunctions(app, 'europe-west2'); connectFunctionsEmulator(fns, '127.0.0.1', 5001)
  await createUserWithEmailAndPassword(auth, `${name}-${Date.now()}@x.test`, 'secret123')
  const fn = (n) => { const f = httpsCallable(fns, n); return async (d) => (await f(d)).data }
  return {
    uid: auth.currentUser.uid,
    start: fn('primpy_startBookingPayment'), complete: fn('primpy_completeBookingPayment'),
    cancel: fn('primpy_cancelBooking'), cards: fn('primpy_savedCards'), connect: fn('primpy_venueStripeConnect'),
  }
}
const attempt = () => `t${Date.now()}${Math.random().toString(36).slice(2, 8)}`
const payWithTestCard = (piId) => stripe.paymentIntents.confirm(piId, { payment_method: 'pm_card_visa' })

let crashed = null
try {
// 1. Deposit: priced on the server, held, then captured once the booking is written.
const a = await mkClient('a')
const s1 = await a.start({ venueId: 'venue1', treatmentIds: ['cut', 'tint'], date, time: '10:00', method: 'deposit', attemptId: attempt(), saveCard: true, price: 1 })
check('deposit priced by the server (20% of £60)', s1.amount === 12 && s1.price === 60, JSON.stringify({ amount: s1.amount, price: s1.price }))
check('card is only held at first', (await payWithTestCard(s1.paymentIntentId)).status === 'requires_capture')
const id1 = (await a.complete({ paymentIntentId: s1.paymentIntentId })).id
const appt1 = (await adb.doc(`appointments/${id1}`).get()).data()
check('booking written as paid deposit', appt1.paymentMethod === 'deposit' && appt1.amountPaid === 12 && appt1.paymentStatus === 'paid', JSON.stringify({ m: appt1.paymentMethod, p: appt1.amountPaid, s: appt1.paymentStatus }))
check('payment captured in Stripe', (await stripe.paymentIntents.retrieve(s1.paymentIntentId)).status === 'succeeded')
check('completing twice returns the same booking', (await a.complete({ paymentIntentId: s1.paymentIntentId })).id === id1)
const l1 = (await adb.doc(`primpyPayments/${s1.paymentIntentId}`).get()).data()
check('ledger records capture and a pending payout', l1.capturedMinor === 1200 && l1.payoutStatus === 'pending' && l1.apptId === id1)

// 2. Someone else can't complete my payment.
const b = await mkClient('b')
check('another user cannot complete my payment', (await code(b.complete({ paymentIntentId: s1.paymentIntentId }))).startsWith('functions/permission-denied'))

// 3. Two people pay for the same slot: one booking, the other's hold is released (nothing charged).
const c = await mkClient('c')
const [sb, sc] = await Promise.all([
  b.start({ venueId: 'venue1', treatmentIds: ['cut'], date, time: '14:00', method: 'full', attemptId: attempt() }),
  c.start({ venueId: 'venue1', treatmentIds: ['cut'], date, time: '14:00', method: 'full', attemptId: attempt() }),
])
await Promise.all([payWithTestCard(sb.paymentIntentId), payWithTestCard(sc.paymentIntentId)])
const race = await Promise.all([code(b.complete({ paymentIntentId: sb.paymentIntentId })), code(c.complete({ paymentIntentId: sc.paymentIntentId }))])
check('one of two paid races for a slot wins', race.filter((r) => r === 'ok').length === 1, JSON.stringify(race))
check('the loser is told it was taken', race.some((r) => r.startsWith('functions/already-exists')))
const loser = race[0] === 'ok' ? sc.paymentIntentId : sb.paymentIntentId
check('the loser’s card hold is cancelled', (await stripe.paymentIntents.retrieve(loser)).status === 'canceled')

// 4. A taken slot is refused before anyone pays.
check('start refuses a slot that is already booked', (await code(c.start({ venueId: 'venue1', treatmentIds: ['cut'], date, time: '14:00', method: 'full', attemptId: attempt() }))).startsWith('functions/already-exists'))
check('start refuses pay-at-venue as a card method', (await code(c.start({ venueId: 'venue1', treatmentIds: ['cut'], date, time: '16:00', method: 'venue', attemptId: attempt() }))).startsWith('functions/invalid-argument'))

// 5. Early cancellation → full refund.
const r1 = await a.cancel({ appointmentId: id1 })
check('early cancel refunds everything', r1.refunded === 12 && r1.reason === 'free_window', JSON.stringify(r1))
const appt1c = (await adb.doc(`appointments/${id1}`).get()).data()
check('booking shows cancelled and refunded', appt1c.status === 'cancelled' && appt1c.paymentStatus === 'refunded' && appt1c.amountPaid === 0, JSON.stringify({ s: appt1c.status, p: appt1c.paymentStatus, a: appt1c.amountPaid }))
const ch = await stripe.charges.retrieve(l1.chargeId)
check('Stripe charge refunded', ch.amount_refunded === 1200)

// 6. Late cancellation (inside the window) → the venue keeps it. Make the window huge instead of waiting.
await adb.doc('users/venue1').update({ cancellationHours: 168 })
const s2 = await a.start({ venueId: 'venue1', treatmentIds: ['tint'], date, time: '16:00', method: 'full', attemptId: attempt() })
await payWithTestCard(s2.paymentIntentId)
const id2 = (await a.complete({ paymentIntentId: s2.paymentIntentId })).id
const r2 = await a.cancel({ appointmentId: id2 })
check('late cancel refunds nothing', r2.refunded === 0 && r2.reason === 'late_cancel', JSON.stringify(r2))
const l2 = (await adb.doc(`primpyPayments/${s2.paymentIntentId}`).get()).data()
check('late cancel leaves the money for the venue payout', l2.cancellation?.refundMinor === 0 && l2.refundedMinor === 0)
await adb.doc('users/venue1').update({ cancellationHours: 24 })

// 7. Tab closed after paying: the webhook writes the booking and captures.
const s3 = await a.start({ venueId: 'venue1', treatmentIds: ['tint'], date, time: '17:00', method: 'full', attemptId: attempt() })
await payWithTestCard(s3.paymentIntentId)
const payload = JSON.stringify({ id: `evt_local_${Date.now()}`, object: 'event', livemode: false, type: 'payment_intent.amount_capturable_updated', data: { object: { id: s3.paymentIntentId, object: 'payment_intent', metadata: { app: 'primpy' } } } })
const post = (body, sig) => fetch('http://127.0.0.1:5001/demo-p/europe-west2/primpy_stripeWebhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body })
check('webhook refuses a bad signature', (await post(payload, 't=1,v1=bad')).status === 400)
const wh = await post(payload, stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC }))
check('webhook accepted', wh.status === 200, String(wh.status))
const l3 = (await adb.doc(`primpyPayments/${s3.paymentIntentId}`).get()).data()
check('webhook wrote the booking and captured', !!l3.apptId && l3.capturedMinor === 1500, JSON.stringify({ appt: l3.apptId, cap: l3.capturedMinor }))
const dup = await (await post(payload, stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC }))).json()
check('replayed event is a no-op', dup.duplicate === true)

// 8. Saved cards: the card from step 1 was saved; add one via SetupIntent; remove it.
const before = (await a.cards({ action: 'list' })).cards
check('card saved at checkout is listed', before.length >= 1 && before[0].last4 === '4242', JSON.stringify(before))
const { clientSecret } = await a.cards({ action: 'setup' })
await stripe.setupIntents.confirm(clientSecret.split('_secret_')[0], { payment_method: 'pm_card_mastercard' })
const after = (await a.cards({ action: 'list' })).cards
check('SetupIntent adds a card', after.length === before.length + 1, JSON.stringify(after))
check('another user cannot remove my card', (await code(b.cards({ action: 'remove', paymentMethodId: after[0].id }))).startsWith('functions/permission-denied'))
await a.cards({ action: 'remove', paymentMethodId: after.find((x) => x.last4 === '4444').id })
check('remove detaches it', (await a.cards({ action: 'list' })).cards.length === before.length)

// 9. Pay with a saved card.
const s4 = await a.start({ venueId: 'venue1', treatmentIds: ['tint'], date, time: '11:00', method: 'full', attemptId: attempt(), paymentMethodId: before[0].id })
await stripe.paymentIntents.confirm(s4.paymentIntentId)
check('saved card pays', typeof (await a.complete({ paymentIntentId: s4.paymentIntentId })).id === 'string')
check('cannot pay with someone else’s card', (await code(b.start({ venueId: 'venue1', treatmentIds: ['tint'], date, time: '12:00', method: 'full', attemptId: attempt(), paymentMethodId: before[0].id }))).startsWith('functions/permission-denied'))

// 10. Venue payouts status (no account yet). A customer can't use it.
await adb.doc(`users/${a.uid}`).set({ role: 'customer' })
check('customers cannot open venue payouts', (await code(a.connect({ action: 'status' }))).startsWith('functions/permission-denied'))

} catch (e) {
  crashed = e
}
console.log(results.join('\n'))
if (crashed) { console.log(`\nStopped early: ${crashed.code || ''} ${crashed.message}`); process.exit(1) }
const failed = results.filter((r) => r.startsWith('FAIL')).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
