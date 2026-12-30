# Outreach previews

Onboard salons from outreach: a CSV of salons becomes one private, unpublished preview each, with
its own claim link. The salon claims it (no admin approval), works through a short checklist and
publishes. Nothing is public until they press Publish.

## Running an import

- **Admin page:** `/admin/outreach` (Firebase Auth custom claim `admin: true`). Upload the CSV,
  press **Check (dry run)**, then **Create previews**, then **Download CSV**.
- **Script:** `node scripts/outreach-previews.mjs salons.csv` (dry run), add `--apply` to write.
  Needs `cd functions && npm ci` and Application Default Credentials for project
  `currentlyremote-snip`. See the header of the script for options.

Input CSV: `salon name, website, area, email` (header optional; with a header, any order).
Output CSV: `name,email,preview_link,status`. **The links exist only in this output** (Firestore
holds a SHA-256 of each token), so keep the file private. `outreach-previews-*.csv` is gitignored.

Statuses: `created (prefill: …)`, `would create (…)` (dry run), `skipped: already listed`
(a venue/listing/preview with the same website domain or name+postcode is already in `users`),
`skipped: already listed (preview exists)`, `skipped: removed by salon`,
`skipped: duplicate row in this CSV`, `error: …`.

Re-running a file is safe: the preview id is derived from the salon's website domain (or its
name + area if it has no website of its own), every write is a Firestore `create()`, nothing
existing is ever updated and no token is ever rotated. Max 200 salons per import.

## What the email to the salon should contain

- The `preview_link` from the CSV ("See your page").
- The same link with `&remove=1` appended as the **remove this preview** link (opens the
  removal confirmation directly; works without signing in, even after the link expires).
- That they should sign in or sign up **with the address this email was sent to**.

## Website prefill

`functions/websitePrefill.js` reads only what the salon's own site states in machine-readable form:
schema.org JSON-LD (LocalBusiness / BeautySalon / HairSalon / NailSalon / DaySpa …: `name`,
`address`, `telephone`, `openingHoursSpecification` / `openingHours`, `makesOffer` /
`hasOfferCatalog`), then schema.org microdata inside a business `itemtype`, then a UK postcode from
a single `<address>` element. Anything else stays blank:

- price only when it is an exact GBP amount ("from £30", ranges and other currencies are blank);
- duration only when stated (`timeRequired` / ISO 8601);
- hours only for days stated; split shifts, overnight hours and dated (holiday) rules are blank;
- one page only (the URL in the CSV, after at most 3 redirects). Free-text pages aren't scraped.

Fetching (`functions/safeFetch.js`): http(s) only, ports 80/443, no credentials in URLs, every
resolved address checked at connect time (private, loopback, link-local/metadata, CGNAT, multicast,
reserved, IPv4-mapped IPv6, ULA… all refused), ≤ 3 redirects each re-checked, 8 s timeout,
1.5 MB body cap, HTML only. Up to 6 sites are read at once.

## Claim, checklist, publish, nudge

| Step | Where |
| --- | --- |
| View preview (token only) | `primpy_getOutreachPreview` → `src/pages/OutreachPreviewPage.tsx` at `/preview/op_…?token=…` |
| Claim (token + matching email, no admin) | `primpy_claimOutreachPreview` |
| Remove this preview (token only) | `primpy_removeOutreachPreview` |
| Checklist (check details, add a photo, confirm prices, publish) | `src/components/PublishChecklist.tsx`, shown under the business dashboard tabs |
| Publish | `primpy_publishVenue` |
| One nudge 2 days after claim if unpublished | `primpy_outreachNudges` (every 6 h; `nudgeSentAt` makes it once only) |

**Claim proof.** The claim needs both the link's token (unexpired) and the signed-in Firebase
Auth email (lowercased) to equal the email the link was sent to. `email_verified` is *not*
required to claim: the token was only ever delivered to that inbox, a claim publishes nothing,
and requiring verification first would add a round trip before the salon sees its dashboard.
**Publishing does require a verified email** (`email_verified` on the ID token; Google/Apple
sign-ins are verified already, password sign-ups get the verification email at sign-up). So
someone who got hold of a forwarded link and registered the salon's address without owning the
inbox can never make the page public.

**Not public until published.** Before a claim the preview lives only in `outreach_previews`,
which has no client rule (the rules' catch-all denies every client read and write). After a claim
the venue is the owner's `users/{uid}` doc with `role: 'barber'`, `listingStatus: 'unlisted'`,
`publishState: 'draft'`; `isPublicVenue` (app) and `claimedVenueRedirect` (Worker) already hide
`unlisted`, so it is not in search, city/category lists or the venue page. Publish sets
`listingStatus: 'listed'`, `publishState: 'published'`. Preview URLs get `X-Robots-Tag: noindex`,
a robots meta tag, `Referrer-Policy: no-referrer` and no canonical (worker/seo.js); they are never
in the sitemap.

## Data

`outreach_previews/{op_<24 hex>}` (server-only): `status` (`preview` | `claimed` | `removed`),
venue fields (`shopName`, `website`, `websiteDomain`, `area`, `barberAddressLine1`,
`barberAddressCity`, `postcode`, `phone`, `openingHours`, `barberServices` with `price`/`duration`
`null` when unknown), `nameKey`, `nameAreaKey`, `outreachEmail`, `claimTokenHash`,
`claimExpiresAt` (30 days), `prefillFound`, `prefillError`, `createdAt`, `createdBy`, `batchId`,
`previewViews`/`previewOpenedAt`, `claimedBy`, `claimedAt`, `nudgeSentAt`, `publishedAt`,
`removedAt`. A removed preview keeps only its name, website and dedup keys.

`outreach_batches/{id}` (server-only): who ran an import, row counts and created preview ids (no links).

## Firestore rules

No rule change is needed: both new collections are covered by the existing catch-all deny.

Optional hardening (NOT applied; the live rules are in londonprojects/firebase-rules). Today
`users/{uid}` is owner-writable, so an owner could flip their own draft to listed without going
through `primpy_publishVenue` (same as any business sign-up can list itself today). To force
publishing through the function:

```
// users/{userId}: keep a draft unpublished unless the server publishes it
allow write: if isOwner(userId)
  && !(resource != null
       && resource.data.get('publishState', '') == 'draft'
       && (request.resource.data.get('publishState', '') != 'draft'
           || request.resource.data.get('listingStatus', '') != 'unlisted'));
```

## Config

No new secrets. Uses `PRIMPY_RESEND_API_KEY` (nudge email), `PRIMPY_EMAIL_FROM`,
`PRIMPY_SITE_URL` as the other functions do.
