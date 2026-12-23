# Primpy

A **Treatwell-style beauty & wellness booking marketplace** built with React + Vite + TypeScript.
Primpy shares the **same backend as the [Snip](../shipyard/apps/snip) app** — the Firebase project
`currentlyremote-snip` (Firestore + Firebase Auth) — so venues, users and bookings interoperate
between the two apps.

The UI follows the v3 "App" redesign (Claude Design handoff): Bricolage Grotesque + Figtree, teal /
amber / ink tokens in `src/index.css`, one breakpoint at 760px (bottom tab bar, no header search or map).

## What it does

- 🔍 Browse by category, search with filters, sort and a price-pin map
- 🏠 Venue pages: multi-select treatments, reviews, about, location, photo gallery, ♥ save
- 📅 Book several treatments at once, pick a date and time, then pay at the venue or pay a deposit / in full (Stripe)
- 🔁 Reschedule or cancel (with a fee message and refunds for prepaid bookings)
- 👤 Email-first log in / sign up modal, Google and Apple sign-in, email verification, password reset, onboarding
- 🗂️ My bookings, booking detail (directions, add to calendar, receipt), inbox, account, payment & receipts, privacy & data
- 🎁 Gift cards, help & cancellation policy, 404 and offline states

## Routes

| Route | Screen |
| --- | --- |
| `/` | Home |
| `/c/:category` | Category landing |
| `/search?q=&area=&category=&sort=` | Search + map |
| `/venue/:id?t=a,b` | Venue (selected treatments in `t`) |
| `/venue/:id/book?t=a,b&d=YYYY-MM-DD&time=HH:MM[&r=apptId]` | Pick a time (`r` = reschedule) |
| `/venue/:id/pay?…` | Payment step |
| `/booked/:id` | Confirmation |
| `/appointments`, `/booking/:id`, `/review/:id` | My bookings, detail, write a review |
| `/account`, `/account/payments`, `/account/privacy` | Account |
| `/saved`, `/inbox`, `/gift`, `/help` | Saved, inbox, gift cards, help |
| `/onboard`, `/verify`, `/reset` | After sign-up, email verification, emailed-link landing |
| `/login`, `/register` | Open the auth modal (kept for deep links) |

Booking state lives in the URL so a held slot survives the login step.

## How it maps to the Snip backend

| Primpy concept | Snip / Firestore |
| --- | --- |
| Venue | `users` doc with `role` in `barber`/`admin` (`shopName`, address, `barberAverageRating`…) |
| Treatment | an entry in the venue's `barberServices` array |
| Booking | an `appointments` doc (`barberId`, `barberName`, `serviceId`, `serviceName`, `date`, `time`, `status`, `price`) |
| User | `users` doc with `role: customer` |

Field names are kept identical so bookings made in Primpy appear in Snip and vice versa.

A multi-treatment booking is **one** `appointments` doc: `serviceName` joins the names with ", ",
`price` / `duration` are totals and `serviceId` is the first treatment. New optional fields:
`serviceIds[]`, `duration`, `paymentMethod` (`venue` | `deposit` | `full`), `amountPaid`,
`paymentIntentId`, `rescheduledAt`. Venue docs may set `depositFraction` (0.2) or
`depositPercent` (20), `phone` and `photos[]`.

Rescheduling updates `date` / `time` on the existing doc. Customers can only read their own
appointments, so the time picker gets busy minute ranges (no names or details) from the
`primpy_busySlots` callable function (`functions/availability.js`). If that call fails the picker
says so and the venue confirms.

Primpy bookings are created and moved by the `primpy_createBooking` / `primpy_rescheduleBooking`
callable functions (`functions/booking.js`), not by the browser. They price the treatments from the
venue's `barberServices`, check the slot (listed times, Mon–Sat, within 14 days, not past, London
time) and take a per-venue-day lock (`primpySlotLocks`) inside a transaction, so two people can't
book the same time. The rules refuse direct Primpy creates; customers may only cancel directly.
Bookings made in the Snip app don't take the lock.

## Getting started

```bash
npm install
cp .env.example .env.local   # already filled with the shared public Firebase config
npm run dev
```

Open http://localhost:5180.

### Firebase config

`.env.local` holds the Firebase **web** config. These are public client values (access is
enforced by the project's Firestore security rules, not by secrecy). To enable all web features,
add a **Web app** in the Firebase console for project `currentlyremote-snip` and paste its
`appId` into `VITE_FIREBASE_APP_ID`. Also add your dev origin (`localhost`) under
**Authentication → Settings → Authorized domains**.

For social login, enable the **Google** and **Apple** providers under Authentication → Sign-in method.
For the emailed links, set the custom action URL (Authentication → Templates) to
`https://<your-domain>/reset`; that page handles both password reset and email verification.

### Payments (Stripe)

Set `VITE_STRIPE_PUBLISHABLE_KEY`. Without it the deposit / pay-in-full options are disabled and
every booking is pay-at-venue. The browser never sets the amount: it calls the shared payments
API at `VITE_API_BASE_URL` (see `src/services/payments.ts`):

- `POST /payments/booking-intent` `{ venueId, treatmentIds, date, time, method, promoCode? }` → `{ clientSecret, paymentIntentId, amount }`
- `POST /payments/refund` `{ appointmentId }` → `{ refunded }`

Both take `Authorization: Bearer <Firebase ID token>`. **These endpoints still need building on the
Express server.**

The rules only let the browser create a booking with `amountPaid: 0`. A deposit / full booking
must carry the `paymentIntentId` (`pi_…`) it was paid with, and the payments server's Stripe webhook
should set `amountPaid` (with the Admin SDK) after checking that PaymentIntent succeeded and belongs
to that customer and booking. Until then, prepaid bookings show £0 paid online.

<!-- REVIEWS agent -->
### Reviews

Reviews live in the shared `reviews` collection (`src/services/reviews.ts`) and are **public**.
A Primpy review's doc id is the booking id, so there is one per booking; the rules only accept it
from that booking's customer, at that venue, after the appointment (status `completed`, or start
time passed and not cancelled / no-show), and show it as **Verified booking**. Fields: `barberId`,
`customerId`, `userId`, `appointmentId`, `rating` (int 1–5), `text` (≤ 2000), `aspects
{clean,value,punct}` (0–5), `treatment`, `authorName` (first name), `barberName`, `createdAt`,
`source: 'primpy-web'`, and the venue's `reply {text, at}` (the only thing a venue may change on a
verified review; authors may delete theirs). Older Snip reviews (auto ids, `comment`…) are read too
and keep their old create / venue-edit rules. The `primpy_onReviewWritten` function
(`functions/reviews.js`) recomputes the venue's `barberAverageRating` / `barberReviewCount` on every
review write. A venue doc may set `cancellationHours` (else 24h) for the trust strip.
Rules tests: `rules-test/reviews.rules.test.mjs`.
<!-- end REVIEWS -->

### Not wired to a backend yet

These screens work in `npm run dev` with local mock behaviour and refuse politely in production
builds. Search for `TODO(backend)`:

- Gift cards and promo codes, saved cards
- Saved venues, interests / area, notification and privacy preferences, inbox read state (stored in
  localStorage; proposed `users` fields in `src/context/UserDataContext.tsx`)
- Inbox items are derived from bookings; venue offers need a `notifications` collection
- Account deletion deletes the Firebase Auth user and cancels upcoming bookings; anonymising the
  `users` doc needs a server function

Also placeholders: the map (`TODO(maps)`), the policy wording (`TODO(content)`), Contact support,
and the privacy policy and terms links. Opening hours are fixed at Mon–Sat 9:00–19:00.

<!-- LOYALTY agent -->
### Primpy Rewards & Refer a friend

Settings: `functions/loyaltyConfig.js`, mirrored in `src/config/loyalty.ts`. A test fails if the two differ.
3 pts per £1 paid online by card (`amountPaid` on deposit/full bookings), 1 pt per £1 paid at the venue.
Points are awarded once a Primpy booking (`source` primpy-web / spotslots-webhook) is completed, or once
its time has passed and it wasn't cancelled. They are reversed on cancel, no-show, full refund or delete.
Rewards (default 1,500 pts → £10, 2,500 → £25) and referrals (£5 each when the friend's first booking
completes; up to 20 rewarded per referrer; new accounts only; one per person; no self-referral) are set there.
The work happens in `functions/loyalty.js`: the trigger `primpy_loyaltyOnAppointmentWritten`, the hourly
`primpy_loyaltySweep`, and the callables `primpy_myReferral` / `primpy_claimReferral`. These write
`loyalty_ledger`, `loyalty_accounts/{uid}`, `loyalty_referral_codes` and `loyalty_referrals`, and only the
server writes them. `?ref=CODE` is captured by `useReferralCapture` (mounted in App).
Redemption isn't built yet: see `TODO(spotslots-voucher)` in `redeemReward()`.

## Build

```bash
npm run build && npm run preview
```

<!-- SUPPLY agent -->
## Cities, venue supply and claiming (SUPPLY)

**Cities.** `src/config/cities.ts` lists the cities (London first, then Manchester, Birmingham, Bristol,
Edinburgh, Leeds, Glasgow, Liverpool) with a map centre, areas and postcode areas. A venue's city comes
from its doc: a `city` field, else `barberAddressCity` / `barberAddressRegion` (a city or one of its
areas), else the postcode (`postcode`, or a full postcode in the address), else London. The chosen city
is `?city=` or the last choice (localStorage `primpy:city`); home, category and search are filtered by
it, and `/city/:slug` is an indexable landing page (head tags + crawler HTML in `worker/seo.js`). A city
with no venues shows "Primpy is coming to {city}" with a form that writes a create-only
`venue_suggestions` doc (read them in the Firebase console). The built-in example venues are London-only
and disappear once London has 5 real venues.

**For business.** `/for-business` is the venue landing page (copy in `src/config/forBusiness.ts`).
The price is a **placeholder** (`FOR_BUSINESS.pricingPlaceholder` in `src/config/siteContent.ts`,
`TODO(owner-pricing)`): confirm it before launch.

**Claim your listing.** Venues imported by the listing API with status `listed` have no owner account.
Their pages show "Is this your business? Claim it" (`src/components/ClaimListingLink.tsx`) →
`/claim/:id` files a `venue_claim_requests` doc → a Primpy admin (Firebase Auth custom claim `admin: true`, set with `getAuth().setCustomUserClaims(uid, { admin: true })` — never `users/{uid}.role`, which venues can set themselves) reviews it at
`/admin/claims` (verify the claimant, e.g. call the venue) → **Approve** calls `primpy_reviewVenueClaim`,
which stores a hashed one-time token on the listing and emails the claimant a `/claim/:id?token=…` link
(valid 14 days; also shown to the admin) → the claimant logs in **with the same email** and
`primpy_claimListedVenue` moves the listing (and its bookings) onto their own `users/{uid}` doc. The old
doc is marked `listingStatus: 'claimed'`, `claimedBy: uid`, and `/venue/<old id>` goes to the owner's page: the Worker
answers with a 301 (it asks the `primpy_venueRedirect` function), and the app does the same if that lookup
fails. The listing API refuses to write to a claimed listing (409 with `claimedVenueId`). The
listing stays live throughout. (Status `preview` listings keep using the private preview link flow.)

**Bulk import.** `scripts/import-venues.mjs` reads a CSV and calls the listing API one venue at a time:

```bash
node scripts/import-venues.mjs scripts/sample-venues.csv --dry-run --default-email listings@primpy.app
PRIMPY_LISTING_API_URL=https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_upsertVenueListing \
PRIMPY_LISTING_API_KEY=… node scripts/import-venues.mjs venues.csv --default-email listings@primpy.app
```

Columns: `name,address,postcode,city,phone,website,category,treatments` (+ optional `email`, `area`,
`bio`, `status`). `treatments` is `Name|minutes|price;Name|minutes|price` and every treatment gets the
row's `category`. Rows are checked with the API's own validator (`functions/venueListingApi.js`) and a
report is printed; `--dry-run` stops there. Sending stays under the API's 60 calls/hour (`--per-hour`,
default 55), waits out `429 Retry-After`, retries network/5xx errors, and writes ids, URLs and any
preview links to `import-results-*.json`. The API needs a contact email per venue (booking alerts go
there until the owner claims it): add an `email` column or pass `--default-email`. Re-running updates
venues matched by name + postcode instead of duplicating them. Options: `--status listed|preview`,
`--source`, `--limit`, `--out`.
<!-- end SUPPLY -->

<!-- APP: PWA, push reminders, store apps -->
## Installable app, push reminders and store apps

- **PWA**: `public/manifest.webmanifest`, `public/sw.js` (the site's single service worker: offline shell,
  hashed-asset caching, never caches Firestore/API calls; also receives FCM web push), `src/pwa/*`
  (registration, install prompt, push). Icons: `npm run icons` (renders `public/favicon.svg` with Playwright).
- **Push**: opt-in after booking (ConfirmationPage) and in Account → Push notifications. Device tokens and the
  `marketingPush` opt-in live in `users/{uid}/private/push` (owner-only). Web push needs
  `VITE_FIREBASE_VAPID_KEY`; without it the push UI is hidden. Functions (`functions/push.js`):
  `primpy_sendBookingReminders` (every 15 min: ~24h and ~2h before, Europe/London, idempotent via
  `appointments.remindersSent`, prunes dead tokens) and `primpy_sendLastMinuteSlot` (callable, venue or admin
  claim; no venue UI yet).
- **Store apps**: Capacitor 8 (`capacitor.config.ts`, `android/`, `ios/`); `npm run cap:sync | cap:android | cap:ios`.
  Setup, Firebase/APNs config and store checklist: [docs/MOBILE_APPS.md](docs/MOBILE_APPS.md).
<!-- end APP -->
