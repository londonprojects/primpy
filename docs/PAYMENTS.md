# Card payments for bookings (Stripe TEST mode)

Everything here is **off by default** and **test mode only**. Nothing in this repo deploys it.

## How money moves

```
customer ──card──▶ Primpy's Stripe account ──(after the visit)──▶ venue's Primpy Stripe Express account
   1. primpy_startBookingPayment   price from the venue's treatments, PaymentIntent with manual capture (card held)
   2. Stripe.js confirms the card  (Payment Element, or a saved card)
   3. primpy_completeBookingPayment / webhook   booking written inside the venue-day lock, then captured
        slot gone → hold cancelled, nothing charged
   4. cancellations                 primpy_cancelBooking: outside the venue's window → full refund; inside → venue keeps it
                                    cancelled any other way (venue, Snip): full refund (backstop trigger)
   5. primpy_paymentsPayoutSweep    hourly; 24h after the start (or once completed / no-show / kept late cancel):
                                    85% of what Primpy kept → venue (idempotent transfer tied to the charge)
                                    no account yet → waits as `awaiting_account`, paid once the venue sets one up
```

* **Deposits** exist only for venues whose doc sets `depositPercent` (20) or `depositFraction` (0.2), the same fields the
  web app already reads. **Cancellation window** = venue `cancellationHours` (else 24h), the same as the trust strip.
* **Fees** (`functions/feePolicy.js`, the one shared definition; the site and app import the same file via
  `src/config/fees.ts`): free to list, no monthly fee. On a new client's first paid Primpy booking with a venue Primpy
  takes 15% of what the venue keeps, capped at £9. Repeat bookings carry no commission; the venue pays only the card fee
  Stripe charged for that payment (read from the charge's balance transaction). The customer pays exactly the listed
  price or deposit. "First" is fixed once, at payout, on `primpyVenueClients/{venueId}__{uid}`, so a fully refunded
  booking doesn't use it up and two payouts can't both count. Each ledger records `fees` (newClient, commission, card fee).
  **Spot Slots card bookings are not on this policy**: Spot Slots pays each payee one fixed `sharePercent` (85%).
* **Saved cards**: one Stripe customer per user (`primpyStripeCustomers/{uid}`), cards added with a SetupIntent or by
  ticking "Save this card" at checkout, listed/removed via `primpy_savedCards`.
* **Spot Slots** is untouched: its payees, payouts and webhook work as before. With Primpy payments off, the pay page
  still offers Spot Slots checkout; with them on, Primpy's own card checkout replaces that link.
* **Venue plan** (fixed-price subscription) goes through the shared stripe-kit Worker instead; see the end.

Code: `functions/payments.js` (all money rules, unit-tested), the `PAYMENTS` block at the end of `functions/index.js`,
`functions/vendor/londonprojects-payments.js` (vendored platform Connect helpers), `src/services/payments.ts`,
`src/components/StripeForm.tsx`, `src/pages/PayPage.tsx`, `src/pages/WalletPage.tsx`, `src/components/CancelModal.tsx`,
`src/pages/business/BusinessPayoutsPage.tsx`.

## Server-only Firestore collections

| Collection | What |
| --- | --- |
| `primpyPayments/{paymentIntentId}` | ledger: customer, venue, treatments, slot, method, amount, booking id, captured / refunded, cancellation decision, payout |
| `primpyStripeCustomers/{uid}` | the user's Stripe customer id |
| `primpyConnectAccounts/{venueId}` | the venue's Stripe Express account id and status |
| `primpyStripeEvents/{eventId}` | webhook idempotency |

The rules' catch-all already denies these to browsers. New appointment fields (server-written only):
`paymentStatus` (`authorized` · `paid` · `partially_refunded` · `refunded` · `failed`), `refundedAmount`, `cancelledBy`.
`amountPaid` goes down by refunds, as for Spot Slots bookings, so loyalty points reverse on a full refund.

## Turn it on (test mode)

1. **Stripe Dashboard, TEST mode**
   * Developers → API keys: copy the **test** secret key (`sk_test_…`) and publishable key (`pk_test_…`).
   * Connect → get started (Express, platform in GB) so `accounts.create` works for venue payouts.
   * Developers → Webhooks → Add endpoint
     `https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_stripeWebhook`, events:
     `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `payment_intent.payment_failed`,
     `payment_intent.canceled`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.
     Copy its signing secret (`whsec_…`).
   * No products or prices are needed for bookings (amounts are per booking).
2. **Firebase secrets** (deploy needs them to exist; use `none` to deploy with payments off):
   ```bash
   firebase functions:secrets:set PRIMPY_STRIPE_SECRET_KEY --project currentlyremote-snip
   firebase functions:secrets:set PRIMPY_STRIPE_WEBHOOK_SECRET --project currentlyremote-snip
   ```
   The functions refuse any key that isn't `sk_test_` / `rk_test_`, and ignore live-mode webhook events.
3. **Server switch**: `functions/.env` → `PRIMPY_PAYMENTS_ENABLED=true` (anything else = off).
4. **Web app**: `.env.local` → `VITE_PRIMPY_PAYMENTS=true` and `VITE_STRIPE_PUBLISHABLE_KEY=pk_test_…`
   (a `pk_live_` key keeps it off).
5. **Rules** (londonprojects/firebase-rules, `projects/currentlyremote-snip/firestore.rules`): apply the `PAYMENTS`
   lines in `primpyUpdateOk()` from this repo's `firestore.rules` so customers can't cancel a card-paid booking
   directly (bypassing the late-cancellation rule). Until then a direct cancel is refunded in full by the backstop.
6. Try it: book with deposit or full, card `4242 4242 4242 4242`, any future expiry/CVC. 3-D Secure: `4000 0027 6000 3184`.

## Tests

```bash
cd functions && npm test                          # functions/test/payments.test.js + the rest
# Rules (needs the Firestore emulator):
npx firebase-tools emulators:exec --only firestore --project demo-p "node rules-test/appointments.rules.test.mjs"
# End to end against Stripe TEST mode (see the header of the file for the .local files it needs):
STRIPE_SECRET_KEY=sk_test_… npx firebase-tools emulators:exec --only auth,functions,firestore --project demo-p \
  "node rules-test/payments.emulator.test.mjs"
```

## Venue plan through the shared stripe-kit Worker

Fixed-price items are what stripe-kit sells, so the venue plan uses it unchanged: `src/config/pay.config.json`,
`src/services/venuePlan.ts` (a copy of `@londonprojects/pay`'s client until that package is published) and the
"Your Primpy plan" card on Business → Payouts. Off unless `VITE_PRIMPY_VENUE_PLAN=true` **and** `pay.config.json` has no
`REPLACE` placeholders. The plan price itself is still `TODO(owner-pricing)`.

To switch it on:

1. Stripe (TEST mode, the account the Worker uses): create product "Primpy for venues" with a monthly price; add
   price metadata `app = primpy`, `plan = venue`.
2. In londonprojects/tempwork `stripe-kit/worker/src/apps.ts` (or its future home), add:
   ```ts
   primpy: {
     store: { type: "firestore", projectId: "currentlyremote-snip", serviceAccountSecret: "PRIMPY_FIREBASE_SA", collection: "primpy_kit_plans" },
     auth:  { type: "firebase", projectId: "currentlyremote-snip" },
     origins: ["https://primpy.app", "https://www.primpy.app", "http://localhost:5180"],
     successUrl: "https://primpy.app/business/payouts?plan=success",
     cancelUrl:  "https://primpy.app/business/payouts?plan=cancelled",
     portalReturnUrl: "https://primpy.app/business/payouts",
   },
   ```
   then `wrangler secret put PRIMPY_FIREBASE_SA` (a service account JSON with Cloud Datastore User on
   currentlyremote-snip) and redeploy the Worker (needs your OK; see stripe-kit's README).
3. Put the Worker URL and price id into `src/config/pay.config.json`, set `VITE_PRIMPY_VENUE_PLAN=true`.
   The Worker's own webhook (stripe-kit README §6) keeps the plan record; nothing in Primpy's functions changes.

## Why not put booking payments in stripe-kit?

The kit's Worker only sells fixed prices from `pay.config.json` and has no Connect. A booking's price has to be worked
out from the venue's treatments in Firestore, inside the same venue-day lock that stops double bookings, and the
venue has to be paid after the visit with refunds decided by Primpy's cancellation rules. Adding "any amount" and
Connect to a Worker that every londonprojects app shares widens what each app can charge, and the Worker isn't
deployed yet. So bookings stay in Primpy's own functions, using the platform's `@londonprojects/payments` helpers
(`calculateFees`, Express onboarding, idempotent transfers) as the shared part. Two small additions to
`createHostTransfer` (`sourceTransaction`, `idempotencyKey`) are marked in the vendored file for upstreaming.

## Known limits (left for later, on purpose)

* A refund after the venue has been paid (e.g. a dispute lost) is not clawed back from the venue automatically; the
  ledger shows it and Stripe's transfer reversal can be done by hand. Disputed payments are held from payout.
* Rescheduling keeps the payment as it is (the price doesn't change on a move).
* Spot Slots payees and Primpy Express accounts are separate Stripe platforms, so a venue sets up payouts once for each.
* If a PaymentIntent is created but its ledger write fails, the card hold expires on its own after 7 days.
