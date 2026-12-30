/**
 * Primpy Cloud Functions (codebase "primpy", Firebase project currentlyremote-snip):
 * booking email alerts, venue availability for the time picker, and creating /
 * rescheduling bookings inside a per-venue-day lock so a slot can't be taken twice.
 * Email alerts only react to `appointments` docs with source == 'primpy-web'; Snip mobile bookings are ignored.
 *
 * Secret: PRIMPY_RESEND_API_KEY (firebase functions:secrets:set PRIMPY_RESEND_API_KEY --project currentlyremote-snip;
 * value "none" deploys with email switched off). Sender domain must be verified in Resend.
 */
import { initializeApp } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https'
import { defineSecret } from 'firebase-functions/params'
import { bookingEmails, changeKind, alertKey } from './emails.js'
import { sendEmail } from './send.js'
import { busyRanges, parseBusyRequest, venueBlockedRanges } from './availability.js' // VENUETOOLS: + venueBlockedRanges
import { BookingError, checkSlot, clashes, lockId, paymentFields, resolveTreatments } from './booking.js'
import {
  MAX_BODY_BYTES,
  bodyExceedsLimit,
  buildListingPatch,
  evaluateRateLimit,
  isJsonContentType,
  validateListingInput,
  verifyApiKey,
} from './venueListingApi.js'
import {
  SpotSlotsApiError,
  ensureVenuePayee,
  getVenuePayee,
  serviceExternalRef,
  startVenuePayeeOnboarding,
  syncServiceToSpotSlots,
  venuePayeeDashboard,
  venuePayoutView,
} from './spotSlotsSync.js'
import {
  applyWebhookEventIdempotent,
  mapSpotSlotsBookingToAppointment,
  parseWebhookEvent,
  resolveBookingTargetFromPayload,
  spotSlotsAppointmentId,
  verifySpotSignature,
} from './spotSlotsWebhook.js'
import {
  PREVIEW_TTL_MS,
  buildClaimedProfilePatch,
  generatePreviewToken,
  hashPreviewToken,
  previewClaimState,
  sanitizePreviewVenue,
} from './previewClaim.js'

initializeApp()
const db = getFirestore()
const RESEND_API_KEY = defineSecret('PRIMPY_RESEND_API_KEY')
const LISTING_API_KEY = defineSecret('PRIMPY_LISTING_API_KEY')
const SPOTSLOTS_API_KEY = defineSecret('SPOTSLOTS_API_KEY')
const SPOTSLOTS_WEBHOOK_SECRET = defineSecret('SPOTSLOTS_WEBHOOK_SECRET')
const EMAIL_FROM = process.env.PRIMPY_EMAIL_FROM || 'Primpy <bookings@primpy.app>'
const SITE_URL = process.env.PRIMPY_SITE_URL || 'https://primpy.app'
const opts = { document: 'appointments/{apptId}', region: 'europe-west2', secrets: [RESEND_API_KEY] }

/**
 * Recipient lookup. Emails never come from the appointment doc, and a client's address
 * comes only from Firebase Auth (a user can write anything into their own users/ doc,
 * so trusting it would let a booker point the "confirmation" at any inbox).
 * The venue address may come from the venue's own profile (only the venue can edit it),
 * and only if that profile really is a venue (role barber/admin).
 */
async function userInfo(uid, { venue = false } = {}) {
  if (!uid || typeof uid !== 'string') return { doc: {}, email: '', name: '', phone: '' }
  const snap = await db.doc(`users/${uid}`).get()
  const doc = snap.exists ? snap.data() : {}
  let authUser = null
  try { authUser = await getAuth().getUser(uid) } catch { /* deleted or unknown */ }
  const authEmail = authUser && !authUser.disabled ? authUser.email || '' : ''
  const isVenue = ['barber', 'admin'].includes(doc.role)
  const email = venue ? (isVenue ? doc.contactEmail || authEmail || doc.email || '' : '') : authEmail
  return { doc, email, name: doc.displayName || authUser?.displayName || '', phone: doc.phone || doc.phoneNumber || authUser?.phoneNumber || '' }
}

/** Claim the alert in a transaction so retries/duplicate events never double-send. */
async function claim(ref, key) {
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref)
    if (s.get(`primpyNotified.${key}`)) return false
    tx.update(ref, { [`primpyNotified.${key}`]: FieldValue.serverTimestamp() })
    return true
  })
}

async function handle(id, ref, before, after) {
  const kind = changeKind(before, after)
  if (!kind) return
  const key = alertKey(kind, after)
  if (!(await claim(ref, key))) return
  try {
    const [venue, client] = await Promise.all([userInfo(after.barberId, { venue: true }), userInfo(after.customerId)])
    if (!venue.email) console.warn(`[primpy] venue ${after.barberId} has no email; venue alert skipped for ${id}`)
    const mails = bookingEmails(kind, { id, appt: after, before, venue: venue.doc, venueEmail: venue.email, client, site: SITE_URL })
    for (const { key: who, ...mail } of mails) {
      await sendEmail({ apiKey: RESEND_API_KEY.value(), from: EMAIL_FROM, idempotencyKey: `primpy-${id}-${key}-${who}`, ...mail })
    }
  } catch (err) {
    // Release the claim so a manual retry/redeploy can send it; log for ops.
    await ref.update({ [`primpyNotified.${key}`]: FieldValue.delete() }).catch(() => {})
    console.error(`[primpy] ${kind} alert failed for ${id}`, err)
  }
}

export const primpy_onAppointmentCreated = onDocumentCreated(opts, (event) =>
  event.data ? handle(event.params.apptId, event.data.ref, null, event.data.data()) : undefined)

export const primpy_onAppointmentUpdated = onDocumentUpdated(opts, (event) =>
  handle(event.params.apptId, event.data.after.ref, event.data.before.data(), event.data.after.data()))

/**
 * Busy time ranges at a venue on a date, for the Primpy time picker. Any signed-in
 * user (guests included) may ask; only minute ranges are returned, never who booked.
 */
export const primpy_busySlots = onCall({ region: 'europe-west2' }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in to check availability.')
  let input
  try { input = parseBusyRequest(req.data) } catch (e) { throw new HttpsError('invalid-argument', e.message) }
  const venue = await db.doc(`users/${input.venueId}`).get()
  if (!venue.exists || !['barber', 'admin'].includes(venue.get('role'))) throw new HttpsError('not-found', 'Venue not found.')
  const snap = await db.collection('appointments')
    .where('barberId', '==', input.venueId)
    .where('date', '==', input.date)
    .get()
  // VENUETOOLS: closed hours and time off count as busy too.
  const blocked = venueBlockedRanges(venue.data(), input.date)
  return { busy: busyRanges(snap.docs.map((d) => ({ id: d.id, data: d.data() })), input.ignoreId, blocked) }
})

/* ---------- Bookings: created and moved server-side so two people can't take one slot ---------- */

const LOCKS = 'primpySlotLocks' // no client access (rules catch-all denies it)

function signedInCustomer(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Log in to book.')
  if (req.auth.token?.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('unauthenticated', 'Log in to book.')
  return req.auth.uid
}

// Never answer 'not-found' from these callables: the web app reads that code as
// "function not deployed yet" and falls back to the old direct write.
const asHttps = (e) => (e instanceof BookingError ? new HttpsError(e.code, e.message) : e)

/** Busy ranges for venue+date inside a transaction, after taking the venue-day lock. */
async function lockAndReadBusy(tx, venueId, date, ignoreId, blocked = []) { // VENUETOOLS: + blocked (hours / time off)
  const lockRef = db.collection(LOCKS).doc(lockId(venueId, date))
  await tx.get(lockRef)
  const snap = await tx.get(db.collection('appointments').where('barberId', '==', venueId).where('date', '==', date))
  // Writing the lock makes concurrent transactions on the same venue-day conflict and retry.
  tx.set(lockRef, { touchedAt: FieldValue.serverTimestamp() })
  return busyRanges(snap.docs.map((d) => ({ id: d.id, data: d.data() })), ignoreId, blocked)
}

const TAKEN = 'Sorry — that time was just booked. Please pick another.'

export const primpy_createBooking = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  const d = req.data ?? {}
  try {
    checkSlot(d.date, d.time)
    const pay = paymentFields(d.paymentMethod, d.paymentIntentId)
    const notes = typeof d.notes === 'string' ? d.notes.slice(0, 1000) : ''
    const venueId = typeof d.venueId === 'string' && d.venueId && !d.venueId.includes('/') ? d.venueId : null
    if (!venueId) throw new BookingError('invalid-argument', 'Venue missing.')
    if (venueId === uid) throw new BookingError('failed-precondition', 'You can’t book your own venue.')
    const venueSnap = await db.doc(`users/${venueId}`).get()
    const venue = venueSnap.data()
    if (!venueSnap.exists || !['barber', 'admin'].includes(venue.role)) throw new BookingError('failed-precondition', 'Venue not found.')
    if (venue.publishState === 'draft') throw new BookingError('failed-precondition', 'Venue not found.')
    const items = resolveTreatments(venue, d.treatmentIds)
    const ref = db.collection('appointments').doc()
    await db.runTransaction(async (tx) => {
      const busy = await lockAndReadBusy(tx, venueId, d.date, null, venueBlockedRanges(venue, d.date)) // VENUETOOLS
      if (clashes(busy, d.time, items.duration)) throw new BookingError('already-exists', TAKEN)
      tx.create(ref, {
        customerId: uid,
        userId: uid,
        barberId: venueId,
        barberName: String(venue.shopName || venue.displayName || 'Venue').slice(0, 200),
        ...items,
        date: d.date,
        time: d.time,
        notes,
        status: 'scheduled',
        ...pay,
        createdAt: new Date().toISOString(),
        source: 'primpy-web',
      })
    })
    return { id: ref.id }
  } catch (e) {
    throw asHttps(e)
  }
})

export const primpy_rescheduleBooking = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  const d = req.data ?? {}
  try {
    checkSlot(d.date, d.time)
    if (typeof d.appointmentId !== 'string' || !d.appointmentId || d.appointmentId.includes('/')) throw new BookingError('invalid-argument', 'Booking missing.')
    const ref = db.doc(`appointments/${d.appointmentId}`)
    const first = await ref.get()
    const appt = first.data()
    if (!first.exists || appt.customerId !== uid) throw new BookingError('permission-denied', 'Booking not found.')
    if (appt.source !== 'primpy-web') throw new BookingError('failed-precondition', 'Change this booking in Snip.')
    if (appt.status !== 'scheduled' && appt.status !== 'confirmed') throw new BookingError('failed-precondition', 'This booking can’t be moved.')
    const duration = typeof appt.duration === 'number' && appt.duration > 0 ? appt.duration : 30
    // VENUETOOLS: the venue's closed hours / time off block a move too.
    const blocked = venueBlockedRanges((await db.doc(`users/${appt.barberId}`).get()).data(), d.date)
    await db.runTransaction(async (tx) => {
      // Firestore transactions must finish every read before the first write (the lock).
      const now = (await tx.get(ref)).data()
      const busy = await lockAndReadBusy(tx, appt.barberId, d.date, ref.id, blocked)
      if (now.status !== appt.status) throw new BookingError('failed-precondition', 'This booking just changed. Refresh and try again.')
      if (clashes(busy, d.time, duration)) throw new BookingError('already-exists', TAKEN)
      tx.update(ref, { date: d.date, time: d.time, rescheduledAt: new Date().toISOString() })
    })
    return { id: ref.id }
  } catch (e) {
    throw asHttps(e)
  }
})

/* ---------- Server-to-server venue listing upsert API ---------- */

const RATE_LIMIT_DOC = 'apiRateLimits/primpy_upsertVenueListing'
const LISTING_LOG_COLLECTION = 'primpyListingApiLog'

/** Find an existing venue doc by normalised name+postcode key first, then by website domain. */
async function findMatch(input) {
  if (input.nameKey) {
    const byName = await db.collection('users').where('nameKey', '==', input.nameKey).limit(1).get()
    if (!byName.empty) {
      const snap = byName.docs[0]
      return { id: snap.id, ref: snap.ref, data: snap.data(), matchedBy: 'nameKey' }
    }
  }
  if (input.websiteDomain) {
    const byDomain = await db.collection('users').where('websiteDomain', '==', input.websiteDomain).limit(1).get()
    if (!byDomain.empty) {
      const snap = byDomain.docs[0]
      return { id: snap.id, ref: snap.ref, data: snap.data(), matchedBy: 'websiteDomain' }
    }
  }
  return null
}

/** Enforce 60 calls/hour in a Firestore transaction via apiRateLimits/primpy_upsertVenueListing. */
async function checkListingRateLimit() {
  const ref = db.doc(RATE_LIMIT_DOC)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const result = evaluateRateLimit(snap.exists ? snap.data() : null, Date.now())
    if (result.allowed) {
      tx.set(ref, result.nextState)
    }
    return result
  })
}

/**
 * Server-to-server HTTPS endpoint for ops agents to create, update or unlist a
 * Primpy venue listing in `users` (role: 'barber'). Never sends email or
 * notifications to the venue.
 *
 * Secret: PRIMPY_LISTING_API_KEY
 *   firebase functions:secrets:set PRIMPY_LISTING_API_KEY --project currentlyremote-snip
 *
 * TODO(auth): v1 intentionally does NOT create a Firebase Auth user — booking
 * alerts already fall back to the venue doc's `contactEmail` (see `userInfo()`
 * above). A later version should offer the venue a login so it can manage its
 * own listing.
 */
export const primpy_upsertVenueListing = onRequest(
  { region: 'europe-west2', secrets: [LISTING_API_KEY] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST')
      res.status(405).json({ error: 'Method not allowed. Use POST.' })
      return
    }

    if (!verifyApiKey(req.get('x-api-key'), LISTING_API_KEY.value())) {
      res.status(401).json({ error: 'Unauthorized.' })
      return
    }

    if (bodyExceedsLimit(req, MAX_BODY_BYTES)) {
      res.status(413).json({ error: 'Request body exceeds 10 KB limit.' })
      return
    }

    if (!isJsonContentType(req.get('content-type'))) {
      res.status(415).json({ error: 'Content-Type must be application/json.' })
      return
    }

    const rate = await checkListingRateLimit()
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSec))
      res.status(429).json({ error: 'Rate limit exceeded. Try again later.' })
      return
    }

    const validated = validateListingInput(req.body)
    if (!validated.ok) {
      res.status(400).json({ error: 'Validation failed.', errors: validated.errors })
      return
    }
    const input = validated.value

    const match = await findMatch(input)
    if (input.status === 'unlisted' && !match) {
      res.status(404).json({ error: 'Venue listing not found.' })
      return
    }

    // Its owner has claimed it: writing here would bring the old copy back (or hide it) and break
    // links to it, and the owner manages their own page now.
    const ownerVenueId = match ? movedVenueId(match.id, match.data) : null
    if (ownerVenueId) {
      res.status(409).json({ error: 'This venue has been claimed by its owner. Nothing was changed.', claimedVenueId: ownerVenueId })
      return
    }

    const { patch, changedFields, action } = buildListingPatch(input, match ? match.data : null)
    let previewToken = null
    let claimExpiresAt = null
    if (input.status === 'preview') {
      previewToken = generatePreviewToken()
      claimExpiresAt = new Date(Date.now() + PREVIEW_TTL_MS).toISOString()
      patch.claimTokenHash = hashPreviewToken(previewToken)
      patch.claimExpiresAt = claimExpiresAt
    }

    let venueId
    let created = false
    if (match) {
      venueId = match.id
      await match.ref.set(patch, { merge: true })
    } else {
      const ref = db.collection('users').doc()
      venueId = ref.id
      created = true
      await ref.set(patch)
    }

    const matchedBy = match ? match.matchedBy : null
    await db.collection(LISTING_LOG_COLLECTION).add({
      timestamp: FieldValue.serverTimestamp(),
      venueId,
      action,
      matchedBy,
      source: input.source || null,
      changedFields,
    })

    const baseUrl = SITE_URL.replace(/\/+$/, '')
    res.status(created ? 201 : 200).json({
      id: venueId,
      created,
      matchedBy,
      status: input.status,
      url: `${baseUrl}/venue/${venueId}`,
      ...(previewToken
        ? {
            previewUrl: `${baseUrl}/preview/${venueId}?token=${encodeURIComponent(previewToken)}`,
            claimExpiresAt,
          }
        : {}),
    })
  },
)

/* ---------- Private Preview & One-Click Claim ---------- */

/**
 * Load an unclaimed preview venue by id + signed token (no sign-in required).
 * Tracks first view and view count so ops knows when a prospect opened it.
 */
export const primpy_getVenuePreview = onCall({ region: 'europe-west2' }, async (req) => {
  const d = req.data ?? {}
  const venueId = typeof d.venueId === 'string' && d.venueId && !d.venueId.includes('/') ? d.venueId.trim() : ''
  const token = typeof d.token === 'string' ? d.token.trim() : ''
  if (!venueId || !token) {
    throw new HttpsError('invalid-argument', 'Preview link is missing its venue id or token.')
  }
  const ref = db.doc(`users/${venueId}`)
  const snap = await ref.get()
  const data = snap.exists ? snap.data() : null
  const state = previewClaimState(data, token, Date.now())
  if (!state.ok) {
    if (state.reason === 'already-claimed') {
      return { ok: false, reason: state.reason, message: state.message, claimedVenueId: state.claimedBy }
    }
    return { ok: false, reason: state.reason, message: state.message }
  }
  // Best-effort open tracking (never blocks viewing).
  const nowIso = new Date().toISOString()
  await ref.set(
    {
      previewViews: FieldValue.increment(1),
      previewLastOpenedAt: nowIso,
      ...(data.previewOpenedAt ? {} : { previewOpenedAt: nowIso }),
    },
    { merge: true },
  ).catch(() => {})

  return {
    ok: true,
    venueId,
    venue: sanitizePreviewVenue(data),
    expiresAt: state.expiresAt || null,
  }
})

/**
 * One-click claim: transfers an unclaimed preview venue onto the signed-in
 * user's `users/{uid}` profile (`role: 'barber'`, `listingStatus: 'listed'`),
 * archives the preview doc so the link cannot be reused, and returns the live
 * venue id (`uid`).
 */
export const primpy_claimVenuePreview = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  const d = req.data ?? {}
  const venueId = typeof d.venueId === 'string' && d.venueId && !d.venueId.includes('/') ? d.venueId.trim() : ''
  const token = typeof d.token === 'string' ? d.token.trim() : ''
  if (!venueId || !token) {
    throw new HttpsError('invalid-argument', 'Preview link is missing its venue id or token.')
  }

  const previewRef = db.doc(`users/${venueId}`)
  const userRef = db.doc(`users/${uid}`)
  const nowIso = new Date().toISOString()

  const claimed = await db.runTransaction(async (tx) => {
    const [previewSnap, userSnap] = await Promise.all([tx.get(previewRef), tx.get(userRef)])
    const previewData = previewSnap.exists ? previewSnap.data() : null
    const state = previewClaimState(previewData, token, Date.now())
    if (!state.ok) {
      if (state.reason === 'already-claimed' && state.claimedBy === uid) {
        return { venueId: uid, shopName: String(previewData?.shopName || 'Your venue'), already: true }
      }
      const code = state.reason === 'not-found' ? 'not-found' : 'failed-precondition'
      throw new HttpsError(code, state.message)
    }

    const userData = userSnap.exists ? userSnap.data() : {}
    if (
      userData?.role === 'barber' &&
      userData?.listingStatus === 'listed' &&
      userData?.claimedFromPreviewId !== venueId &&
      Array.isArray(userData?.barberServices) &&
      userData.barberServices.length > 0
    ) {
      throw new HttpsError(
        'failed-precondition',
        `This account already manages "${userData.shopName || 'another venue'}". Sign in with a new account to claim "${previewData.shopName || 'this venue'}".`,
      )
    }

    const patch = buildClaimedProfilePatch(previewData, venueId, userData, nowIso)
    tx.set(userRef, patch, { merge: true })

    if (venueId !== uid) {
      tx.set(
        previewRef,
        {
          role: 'barber_preview_claimed',
          listingStatus: 'claimed',
          claimed: true,
          claimedBy: uid,
          claimedAt: nowIso,
          claimTokenHash: FieldValue.delete(),
          updatedAt: nowIso,
        },
        { merge: true },
      )
    }

    return { venueId: uid, shopName: String(patch.shopName || 'Your venue'), already: false }
  })

  return claimed
})

/* ---------- OUTREACH previews: CSV -> private unpublished previews, email-bound claim, publish, nudge ----------
 * Logic and data model: outreachPreviews.js (pure, tested), websitePrefill.js, safeFetch.js.
 * outreach_previews/* has no client rule, so the rules' catch-all denies every client read/write. */
import { onSchedule as outreachOnSchedule } from 'firebase-functions/v2/scheduler'
import {
  MAX_IMPORT_ROWS,
  OUTREACH_COLLECTION,
  REMOVED_PREVIEW_DROPS,
  buildOutreachClaimPatch,
  buildPublishPatch,
  fetchWebsitePrefill,
  firestoreOutreachStore,
  isOutreachPreviewId,
  maskEmail,
  nudgeDue,
  outreachNudgeEmail,
  outreachPreviewState,
  outreachRemoveState,
  publicOutreachPreview,
  publishChecklist,
  readOutreachCsv,
  runOutreachImport,
  toOutputCsv,
} from './outreachPreviews.js'

const OUTREACH_BATCHES = 'outreach_batches'

function outreachArgs(req) {
  const d = req.data ?? {}
  const id = typeof d.id === 'string' ? d.id.trim() : ''
  const token = typeof d.token === 'string' ? d.token.trim() : ''
  if (!isOutreachPreviewId(id) || !token || token.length > 200) {
    throw new HttpsError('invalid-argument', 'This preview link is missing its id or token.')
  }
  return { id, token }
}

/**
 * Admin only (Firebase Auth custom claim `admin: true`). { csv: string, apply?: boolean }
 * -> { batchId, apply, counts, results: [{ name, email, preview_link, status }], csv }.
 * Dry run unless apply === true. Create-only: never updates an existing listing or preview,
 * so a rerun creates nothing and never rotates a token. Raw links exist only in this response.
 */
export const primpy_importOutreachPreviews = onCall(
  { region: 'europe-west2', timeoutSeconds: 540, memory: '512MiB' },
  async (req) => {
    const uid = signedInCustomer(req)
    if (req.auth?.token?.admin !== true) throw new HttpsError('permission-denied', 'Only Primpy admins can import outreach previews.')
    const d = req.data ?? {}
    if (typeof d.csv !== 'string' || !d.csv.trim()) throw new HttpsError('invalid-argument', 'Upload a CSV with salon name, website, area and email.')
    if (d.csv.length > 500_000) throw new HttpsError('invalid-argument', 'That CSV is too large.')
    const rows = readOutreachCsv(d.csv)
    if (!rows.length) throw new HttpsError('invalid-argument', 'The CSV has no salons in it.')
    if (rows.length > MAX_IMPORT_ROWS) throw new HttpsError('invalid-argument', `At most ${MAX_IMPORT_ROWS} salons per import. Split the file.`)
    const apply = d.apply === true
    const batchRef = db.collection(OUTREACH_BATCHES).doc()
    const { results, counts } = await runOutreachImport(rows, {
      store: firestoreOutreachStore(db),
      prefill: d.prefill === false ? null : fetchWebsitePrefill,
      apply,
      siteUrl: SITE_URL,
      createdBy: uid,
      batchId: batchRef.id,
    })
    if (apply) {
      // Counts and ids only: the links (tokens) are never stored.
      await batchRef.set({ createdAt: new Date().toISOString(), createdBy: uid, rows: rows.length, counts, previewIds: results.filter((r) => r.preview_link).map((r) => r.id) }).catch(() => {})
    }
    const out = results.map(({ name, email, preview_link, status }) => ({ name, email, preview_link, status }))
    return { batchId: apply ? batchRef.id : null, apply, counts, results: out, csv: toOutputCsv(out) }
  },
)

/** Token holder (no sign-in needed): the preview's venue fields, or why it can't be shown. */
export const primpy_getOutreachPreview = onCall({ region: 'europe-west2' }, async (req) => {
  const { id, token } = outreachArgs(req)
  const ref = db.collection(OUTREACH_COLLECTION).doc(id)
  const snap = await ref.get()
  const data = snap.exists ? snap.data() : null
  const state = outreachPreviewState(data, token, Date.now())
  if (!state.ok) {
    if (state.reason === 'already-claimed' && data?.publishedAt && data?.claimedBy) {
      return { ok: false, reason: state.reason, message: 'This page is live.', liveVenueId: data.claimedBy }
    }
    return { ok: false, reason: state.reason, message: state.message }
  }
  const nowIso = new Date().toISOString()
  await ref.set({ previewViews: FieldValue.increment(1), previewLastOpenedAt: nowIso, ...(data.previewOpenedAt ? {} : { previewOpenedAt: nowIso }) }, { merge: true }).catch(() => {})
  return { ok: true, id, venue: publicOutreachPreview(data), expiresAt: new Date(state.expiresAt).toISOString(), emailHint: maskEmail(data.outreachEmail) }
})

/**
 * Claim from the link, no admin approval: needs the link's token (not expired) AND the signed-in
 * account's email (Firebase Auth, lowercased) to be the address the link was sent to.
 * The venue moves onto the claimant's users/{uid} doc UNPUBLISHED (listingStatus 'unlisted',
 * publishState 'draft'); nothing is public until primpy_publishVenue.
 */
export const primpy_claimOutreachPreview = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  const { id, token } = outreachArgs(req)
  const email = typeof req.auth?.token?.email === 'string' ? req.auth.token.email.trim().toLowerCase() : ''
  const previewRef = db.collection(OUTREACH_COLLECTION).doc(id)
  const userRef = db.doc(`users/${uid}`)
  const nowIso = new Date().toISOString()
  return db.runTransaction(async (tx) => {
    const [previewSnap, userSnap] = await Promise.all([tx.get(previewRef), tx.get(userRef)])
    const preview = previewSnap.exists ? previewSnap.data() : null
    const state = outreachPreviewState(preview, token, Date.now(), { claimantEmail: email, claimantUid: uid })
    if (!state.ok) {
      if (state.reason === 'already-yours') return { venueId: uid, shopName: String(preview.shopName || 'Your venue'), already: true }
      // Never 'not-found' from a callable (the web app reads it as "not deployed").
      throw new HttpsError(state.reason === 'wrong-email' ? 'permission-denied' : 'failed-precondition', state.message)
    }
    const userData = userSnap.exists ? userSnap.data() : {}
    if (
      ['barber', 'admin'].includes(userData?.role) &&
      Array.isArray(userData?.barberServices) &&
      userData.barberServices.length > 0 &&
      userData.claimedFromOutreachPreviewId !== id
    ) {
      throw new HttpsError('failed-precondition', `This account already manages "${userData.shopName || 'another venue'}". Sign up with a new account using ${maskEmail(email)} to claim "${preview.shopName || 'this salon'}".`)
    }
    tx.set(userRef, buildOutreachClaimPatch(preview, id, userData, nowIso, email), { merge: true })
    tx.update(previewRef, { status: 'claimed', claimedBy: uid, claimedAt: nowIso, claimTokenHash: FieldValue.delete(), nudgeSentAt: null, updatedAt: nowIso })
    return { venueId: uid, shopName: String(preview.shopName || 'Your venue'), already: false }
  })
})

/** "Remove this preview" from the link (no sign-in): hides it for good and keeps only what stops a rerun recreating it. */
export const primpy_removeOutreachPreview = onCall({ region: 'europe-west2' }, async (req) => {
  const { id, token } = outreachArgs(req)
  const ref = db.collection(OUTREACH_COLLECTION).doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const state = outreachRemoveState(snap.exists ? snap.data() : null, token)
    if (!state.ok) throw new HttpsError('failed-precondition', state.message)
    if (state.already) return { removed: true }
    const patch = { status: 'removed', removedAt: new Date().toISOString() }
    for (const f of REMOVED_PREVIEW_DROPS) patch[f] = FieldValue.delete()
    tx.update(ref, patch)
    return { removed: true }
  })
})

/**
 * Owner: publish their claimed venue once the checklist is done (details, photo, prices).
 * Requires a verified sign-in email: the claim only needed the emailed link, publishing is the public step.
 */
export const primpy_publishVenue = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  if (req.auth?.token?.email_verified !== true) {
    throw new HttpsError('failed-precondition', 'Verify your email address first: we’ve sent you a link. Then press Publish again.')
  }
  const userRef = db.doc(`users/${uid}`)
  const nowIso = new Date().toISOString()
  const res = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef)
    const doc = snap.exists ? snap.data() : null
    if (!doc || !['barber', 'admin'].includes(doc.role)) throw new HttpsError('failed-precondition', 'Only venue accounts can publish.')
    const c = publishChecklist(doc)
    if (c.published) return { published: true, already: true, previewId: doc.claimedFromOutreachPreviewId || null }
    if (!c.canPublish) throw new HttpsError('failed-precondition', `Finish these first: ${c.missing.join(', ')}.`)
    tx.set(userRef, buildPublishPatch(nowIso), { merge: true })
    return { published: true, already: false, previewId: doc.claimedFromOutreachPreviewId || null }
  })
  if (!res.already && isOutreachPreviewId(res.previewId)) {
    await db.collection(OUTREACH_COLLECTION).doc(res.previewId).set({ publishedAt: nowIso }, { merge: true }).catch(() => {})
  }
  return { published: true, already: res.already }
})

/** One reminder email, 2 days after a claim, if the owner still hasn't published. nudgeSentAt makes it once only. */
export const primpy_outreachNudges = outreachOnSchedule(
  { schedule: 'every 6 hours', region: 'europe-west2', secrets: [RESEND_API_KEY] },
  async () => {
    const snap = await db.collection(OUTREACH_COLLECTION).where('nudgeSentAt', '==', null).limit(300).get()
    const nowMs = Date.now()
    for (const d of snap.docs) {
      const preview = d.data()
      if (preview.status !== 'claimed' || !preview.claimedBy) continue
      const ownerRef = db.doc(`users/${preview.claimedBy}`)
      const nowIso = new Date().toISOString()
      // Claim the nudge in a transaction so overlapping runs can't both send it.
      const due = await db.runTransaction(async (tx) => {
        const [p, o] = await Promise.all([tx.get(d.ref), tx.get(ownerRef)])
        const pd = p.data()
        const od = o.exists ? o.data() : null
        if (pd?.nudgeSentAt) return null
        if (!nudgeDue(pd, od, nowMs)) {
          // Published (or owner gone) after the 2 days: record that no nudge is needed, so it's never sent.
          if (toNudgeAge(pd, nowMs) && (!od || publishChecklist(od).published)) tx.update(d.ref, { nudgeSentAt: 'not-needed' })
          return null
        }
        tx.update(d.ref, { nudgeSentAt: nowIso })
        return od
      })
      if (!due) continue
      try {
        let to = ''
        try { to = (await getAuth().getUser(preview.claimedBy)).email || '' } catch { /* deleted */ }
        if (!to) throw new Error('no email')
        const mail = outreachNudgeEmail({ shopName: due.shopName || preview.shopName, siteUrl: SITE_URL, checklist: publishChecklist(due) })
        await sendEmail({ apiKey: RESEND_API_KEY.value(), from: EMAIL_FROM, idempotencyKey: `primpy-outreach-nudge-${d.id}`, to, ...mail })
      } catch (err) {
        if (String(err?.message) === 'no email') {
          await d.ref.update({ nudgeSentAt: 'no-email' }).catch(() => {})
        } else {
          // Release so the next run retries; Resend's Idempotency-Key stops a double send meanwhile.
          await d.ref.update({ nudgeSentAt: null }).catch(() => {})
          console.error(JSON.stringify({ kind: 'outreach_nudge_failed', previewId: d.id }))
        }
      }
    }
  },
)

/** True once 2 days have passed since the claim. */
function toNudgeAge(preview, nowMs) {
  const at = Date.parse(preview?.claimedAt || '')
  return Number.isFinite(at) && nowMs - at >= 2 * 86_400_000
}
/* ---------- end OUTREACH ---------- */

/* ---------- Spot Slots Model A: Service Sync + Signed Webhook & Payout Ledger ---------- */

const SPOT_BOOKINGS_COLLECTION = 'spotBookings'
const SPOT_WEBHOOK_EVENTS_COLLECTION = 'spotWebhookEvents'
const SPOT_EXPERIENCE_MAP_COLLECTION = 'spotExperienceMap'

/**
 * The venue a callable acts on: the caller's own, or any venue for an admin.
 * Returns { businessId, bizRef, biz }.
 */
async function venueForCaller(req, { verb }) {
  const uid = signedInCustomer(req)
  const d = req.data ?? {}
  const businessId = typeof d.businessId === 'string' && d.businessId.trim() ? d.businessId.trim() : uid
  if (businessId.includes('/')) throw new HttpsError('invalid-argument', 'Invalid businessId.')

  if (businessId !== uid) {
    const callerSnap = await db.doc(`users/${uid}`).get()
    const callerRole = callerSnap.exists ? callerSnap.get('role') : null
    if (callerRole !== 'admin') throw new HttpsError('permission-denied', `You can only ${verb} for your own venue.`)
  }

  const bizRef = db.doc(`users/${businessId}`)
  const bizSnap = await bizRef.get()
  if (!bizSnap.exists) throw new HttpsError('failed-precondition', 'Venue not found.')
  const biz = bizSnap.data()
  if (!['barber', 'admin'].includes(biz.role)) {
    throw new HttpsError('failed-precondition', `Only venue accounts can ${verb}.`)
  }
  return { businessId, bizRef, biz }
}

/** The venue's sign-in email (Firebase Auth, not its editable profile), for Stripe's payout setup. */
async function venueEmail(businessId) {
  try {
    return (await getAuth().getUser(businessId)).email || null
  } catch {
    return null
  }
}

/**
 * Sync one or all bookable services for a venue (`users/{businessId}.barberServices`)
 * to Spot Slots as Experiences, saving each returned `spotExperienceId` back onto the
 * service and recording the reverse lookup in `spotExperienceMap/{spotExperienceId}`.
 *
 * Secret: SPOTSLOTS_API_KEY
 *   firebase functions:secrets:set SPOTSLOTS_API_KEY --project currentlyremote-snip
 */
export const primpy_syncServiceToSpotSlots = onCall(
  { region: 'europe-west2', secrets: [SPOTSLOTS_API_KEY] },
  async (req) => {
    const d = req.data ?? {}
    const { businessId, bizRef, biz } = await venueForCaller(req, { verb: 'sync services' })

    // Venues we've kept to pay-at-the-salon are never put on Spot Slots, so no card option (and no card fee) appears.
    // This only stops new syncs; treatments already on Spot Slots stay there.
    if (biz.payAtSalonOnly === true) return { businessId, results: [] }

    const services = Array.isArray(biz.barberServices) ? biz.barberServices.map((s) => ({ ...s })) : []
    const targetIds = Array.isArray(d.serviceIds) && d.serviceIds.length
      ? new Set(d.serviceIds.map(String))
      : typeof d.serviceId === 'string' && d.serviceId.trim()
        ? new Set([d.serviceId.trim()])
        : null

    const apiKey = SPOTSLOTS_API_KEY.value()
    const results = []
    let changed = false

    // The venue is a Spot Slots payee, and each of its experiences names it, so
    // Spot Slots holds the venue's share of every booking and pays it once the
    // venue has set up Stripe payouts. Without that link Spot Slots would pay
    // the whole booking to Primpy, so nothing is synced until it's in place.
    let payeeRef
    try {
      payeeRef = (await ensureVenuePayee({ id: businessId, ...biz }, { apiKey, email: await venueEmail(businessId) })).ref
    } catch (err) {
      const code = err instanceof SpotSlotsApiError ? err.code : 'PAYEE_SETUP_FAILED'
      console.warn(`[primpy] Spot Slots payee setup failed for ${businessId}`, {
        code,
        status: err instanceof SpotSlotsApiError ? err.status : null,
        message: err instanceof Error ? err.message : String(err),
      })
      const error = code === 'SPOTSLOTS_NOT_CONFIGURED'
        ? err.message
        : 'Could not set the venue up for payouts on Spot Slots, so treatments weren’t synced. Try again shortly.'
      return {
        businessId,
        results: services
          .map((svc, i) => ({ svc, svcId: String(svc?.id || `svc-${i}`) }))
          .filter(({ svc, svcId }) => svc && typeof svc === 'object' && svc.name && (!targetIds || targetIds.has(svcId)))
          .map(({ svcId }) => ({ serviceId: svcId, ok: false, code, error, spotExperienceId: null })),
      }
    }

    for (let i = 0; i < services.length; i++) {
      const svc = services[i]
      if (!svc || typeof svc !== 'object' || !svc.name) continue
      const svcId = String(svc.id || `svc-${i}`)
      if (targetIds && !targetIds.has(svcId)) continue

      try {
        const synced = await syncServiceToSpotSlots(
          { id: businessId, ...biz },
          { ...svc, id: svcId, title: svc.title || svc.name },
          { apiKey, payeeRef },
        )
        // spotBookingEnabled: whether customers can actually book and pay on Spot Slots.
        services[i] = {
          ...svc,
          id: svcId,
          spotExperienceId: synced.spotExperienceId,
          spotBookingEnabled: synced.bookingEnabled === true,
        }
        changed = true
        await db.collection(SPOT_EXPERIENCE_MAP_COLLECTION).doc(synced.spotExperienceId).set({
          businessId,
          serviceId: svcId,
          externalRef: synced.externalRef,
          updatedAt: new Date().toISOString(),
        })
        results.push({ serviceId: svcId, ok: true, ...synced })
      } catch (err) {
        console.warn(`[primpy] Spot Slots sync failed for ${businessId}/${svcId}`, {
          code: err instanceof SpotSlotsApiError ? err.code : 'SYNC_FAILED',
          status: err instanceof SpotSlotsApiError ? err.status : null,
          message: err instanceof Error ? err.message : String(err),
          spotExperienceId: err instanceof SpotSlotsApiError ? err.spotExperienceId : null,
        })
        if (err instanceof SpotSlotsApiError && err.spotExperienceId) {
          // On Spot Slots as a draft (e.g. payouts not set up): not bookable yet.
          services[i] = { ...svc, id: svcId, spotExperienceId: err.spotExperienceId, spotBookingEnabled: false }
          changed = true
          await db.collection(SPOT_EXPERIENCE_MAP_COLLECTION).doc(err.spotExperienceId).set({
            businessId,
            serviceId: svcId,
            externalRef: serviceExternalRef(businessId, svcId),
            updatedAt: new Date().toISOString(),
          })
        }
        results.push({
          serviceId: svcId,
          ok: false,
          code: err instanceof SpotSlotsApiError ? err.code : 'SYNC_FAILED',
          error: err instanceof Error ? err.message : 'Could not sync service to Spot Slots.',
          spotExperienceId: err instanceof SpotSlotsApiError ? err.spotExperienceId : null,
        })
      }
    }

    if (changed) {
      await bizRef.set({ barberServices: services, updatedAt: new Date().toISOString() }, { merge: true })
    }

    return { businessId, results }
  },
)

const PAYOUT_ACTIONS = new Set(['status', 'setup', 'dashboard'])

/**
 * The venue's payouts (Business dashboard → Payouts). Spot Slots holds each
 * venue's share of its card bookings and pays it to the venue's own Stripe
 * account once the venue has set one up here.
 *
 *   { action: 'status' }    → { payout: venuePayoutView | null }
 *   { action: 'setup' }     → { url, testMode }  Stripe-hosted payout setup (or straight back in test mode)
 *   { action: 'dashboard' } → { url, testMode }  Stripe Express dashboard (url null in test mode)
 */
export const primpy_venuePayouts = onCall(
  { region: 'europe-west2', secrets: [SPOTSLOTS_API_KEY] },
  async (req) => {
    const action = typeof req.data?.action === 'string' ? req.data.action : 'status'
    if (!PAYOUT_ACTIONS.has(action)) throw new HttpsError('invalid-argument', 'Unknown action.')
    const { businessId, biz } = await venueForCaller(req, { verb: 'manage payouts' })
    const apiKey = SPOTSLOTS_API_KEY.value()

    try {
      if (action === 'status') {
        return { payout: venuePayoutView(await getVenuePayee(businessId, { apiKey })) }
      }
      // Make sure the venue is a payee (and its name/email are current) before linking to Stripe.
      await ensureVenuePayee({ id: businessId, ...biz }, { apiKey, email: await venueEmail(businessId) })
      if (action === 'setup') {
        const back = `${SITE_URL}/business/payouts`
        return await startVenuePayeeOnboarding(
          businessId,
          { returnUrl: `${back}?stripe=done`, refreshUrl: `${back}?stripe=expired` },
          { apiKey },
        )
      }
      return await venuePayeeDashboard(businessId, { apiKey })
    } catch (err) {
      if (err instanceof HttpsError) throw err
      console.warn(`[primpy] venue payouts ${action} failed for ${businessId}`, {
        code: err instanceof SpotSlotsApiError ? err.code : 'PAYOUTS_FAILED',
        status: err instanceof SpotSlotsApiError ? err.status : null,
        message: err instanceof Error ? err.message : String(err),
      })
      const msg = err instanceof SpotSlotsApiError && err.status >= 400 && err.status < 500
        ? err.message
        : 'Payouts are unavailable right now. Try again shortly.'
      throw new HttpsError(err instanceof SpotSlotsApiError && err.status === 503 ? 'unavailable' : 'failed-precondition', msg)
    }
  },
)

/**
 * Signed Spot Slots webhook handler (also exposed at `POST /api/webhooks/spotslots` via Worker).
 *
 * - Verifies `Spot-Signature` (HMAC-SHA256 of `${t}.${rawBody}`, 5-min window) using `SPOTSLOTS_WEBHOOK_SECRET`.
 * - Deduplicates by `event.id` in `spotWebhookEvents/{eventId}` inside a Firestore transaction.
 * - Upserts the authoritative payout ledger in `spotBookings/{spotBookingId}` (credits/reverses
 *   `businessOwedCents`, flags `voucherSwapped` when `data.booking.voucher` is present on cancellation).
 * - Mirrors the booking into `appointments/spotslots_<bookingId>` so customers see it in `/appointments`.
 *
 * Secret: SPOTSLOTS_WEBHOOK_SECRET
 *   firebase functions:secrets:set SPOTSLOTS_WEBHOOK_SECRET --project currentlyremote-snip
 */
export const primpy_spotSlotsWebhook = onRequest(
  { region: 'europe-west2', secrets: [SPOTSLOTS_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST')
      res.status(405).json({ error: 'Method not allowed. Use POST.' })
      return
    }

    const rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}))
    if (!verifySpotSignature(req.get('spot-signature'), rawBody, SPOTSLOTS_WEBHOOK_SECRET.value())) {
      res.status(401).json({ error: 'Invalid Spot-Signature.' })
      return
    }

    const parsed = parseWebhookEvent(req.body)
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error })
      return
    }
    if (parsed.ignored) {
      res.status(200).json({ ok: true, ignored: true, type: parsed.event.type })
      return
    }
    const event = parsed.event

    // Resolve businessId & serviceId from externalRef or spotExperienceMap/{spotExperienceId}.
    const fromPayload = resolveBookingTargetFromPayload(event.booking)
    let businessId = fromPayload.businessId
    let serviceId = fromPayload.serviceId
    if ((!businessId || !serviceId) && fromPayload.spotExperienceId) {
      const mapSnap = await db.collection(SPOT_EXPERIENCE_MAP_COLLECTION).doc(fromPayload.spotExperienceId).get()
      if (mapSnap.exists) {
        const md = mapSnap.data()
        businessId = businessId || md.businessId || null
        serviceId = serviceId || md.serviceId || null
      }
    }

    const envRate = Number(process.env.PRIMPY_PLATFORM_FEE_RATE)
    const platformFeeRate = Number.isFinite(envRate) && envRate >= 0 && envRate <= 1 ? envRate : undefined

    // Atomic idempotency check + payout ledger update inside one Firestore transaction.
    const eventRef = db.collection(SPOT_WEBHOOK_EVENTS_COLLECTION).doc(event.id.replace(/\//g, '_'))
    const bookingRef = db.collection(SPOT_BOOKINGS_COLLECTION).doc(event.bookingId.replace(/\//g, '_'))
    const txResult = await db.runTransaction(async (tx) => {
      const store = {
        hasEvent: async () => (await tx.get(eventRef)).exists,
        getBooking: async () => {
          const s = await tx.get(bookingRef)
          return s.exists ? s.data() : null
        },
        saveBooking: async (_id, ledger) => {
          tx.set(bookingRef, ledger, { merge: true })
        },
        saveEvent: async (_id, meta) => {
          tx.create(eventRef, { ...meta, receivedAt: FieldValue.serverTimestamp() })
        },
      }
      return applyWebhookEventIdempotent(event, store, { businessId, serviceId, platformFeeRate })
    })

    if (txResult.duplicate) {
      res.status(200).json({ ok: true, duplicate: true })
      return
    }

    const ledger = txResult.ledger
    let venueName = ''
    if (ledger.businessId) {
      const vSnap = await db.doc(`users/${ledger.businessId}`).get()
      if (vSnap.exists) {
        const vd = vSnap.data()
        venueName = String(vd.shopName || vd.displayName || '').trim()
      }
    }

    let customerId = null
    if (ledger.customerEmail) {
      try {
        const authUser = await getAuth().getUserByEmail(ledger.customerEmail)
        if (authUser && !authUser.disabled) customerId = authUser.uid
      } catch {
        // Customer hasn't signed up on Primpy yet; booking is still stored with customerEmail.
      }
    }

    const apptId = spotSlotsAppointmentId(event.bookingId)
    const apptData = mapSpotSlotsBookingToAppointment(event, {
      venueId: ledger.businessId || 'spotslots',
      venueName,
      customerId,
      serviceId: ledger.serviceId || '',
    })
    await db.collection('appointments').doc(apptId).set(apptData, { merge: true })

    res.status(200).json({
      ok: true,
      spotBookingId: ledger.spotBookingId,
      appointmentId: apptId,
      status: ledger.status,
      businessOwedCents: ledger.businessOwedCents,
      voucherSwapped: ledger.voucherSwapped,
    })
  },
)

/* ---------- SUPPLY agent: claim an imported listing (see venueClaims.js & claimObservability.js) ---------- */
// ESM imports are hoisted, so they can live in this block.
import { onSchedule as supplyOnSchedule } from 'firebase-functions/v2/scheduler'
import {
  CLAIM_REQUESTS,
  OWNER_CLAIM_FIELDS,
  buildApproval,
  buildListingClaimedPatch,
  buildRejection,
  claimLinkEmail,
  claimUrl,
  claimedVenueRedirect,
  listedClaimState,
  movedVenueId,
  parseClaimInput,
  parseReviewInput,
  reviewState,
} from './venueClaims.js'
import { autoApproveDecision, buildRevocation, digestEmail, revokeUrl, verifyRevoke } from './claimAutoApprove.js'

/** reviewedBy on requests approved by claimAutoApprove.js rather than a person. */
const AUTO_REVIEWER = 'auto-email-domain'
/** Signs the revoke links in the daily digest: firebase functions:secrets:set PRIMPY_CLAIM_REVOKE_SECRET */
const CLAIM_REVOKE_SECRET = defineSecret('PRIMPY_CLAIM_REVOKE_SECRET')
const FUNCTIONS_URL = process.env.PRIMPY_FUNCTIONS_URL || 'https://europe-west2-currentlyremote-snip.cloudfunctions.net'
import {
  ALERT_EMAIL_STATUSES,
  CLAIM_ALERTS_COLLECTION,
  CLAIM_EVENTS_COLLECTION,
  SUBMIT_FAILURE_WINDOW_MS,
  buildSafeAlert,
  buildSafeClaimEvent,
  evaluateSubmitFailureAlert,
  findStuckPendingClaimAlerts,
  generateSupportRef,
  normalizeSupportRef,
  parseResendWebhookEvent,
  parseSubmitFailureInput,
  verifyResendSignature,
} from './claimObservability.js'

const RESEND_WEBHOOK_SECRET = defineSecret('PRIMPY_RESEND_WEBHOOK_SECRET')

/** Write a strictly PII-free claim lifecycle event to `claim_events` and structured Cloud Logging. */
async function recordClaimEvent(fields) {
  const ev = buildSafeClaimEvent(fields)
  console.log(JSON.stringify({ kind: 'claim_event', ...ev }))
  try {
    await db.collection(CLAIM_EVENTS_COLLECTION).add({ ...ev, recordedAt: FieldValue.serverTimestamp() })
  } catch {
    console.error(JSON.stringify({ kind: 'claim_event_write_failed', stage: ev.stage, supportRef: ev.supportRef }))
  }
  return ev
}

/** Write a strictly PII-free operational alert to `claim_alerts`, Cloud Logging, and optional webhook. */
async function emitClaimAlert(alertFields, { dedupeId = null } = {}) {
  const alert = buildSafeAlert(alertFields)
  if (dedupeId) {
    const ref = db.collection(CLAIM_ALERTS_COLLECTION).doc(dedupeId.replace(/\//g, '_'))
    const created = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (snap.exists) return false
      tx.create(ref, { ...alert, recordedAt: FieldValue.serverTimestamp() })
      return true
    })
    if (!created) return { emitted: false, alert }
  } else {
    await db.collection(CLAIM_ALERTS_COLLECTION).add({ ...alert, recordedAt: FieldValue.serverTimestamp() })
  }
  console.error(JSON.stringify({ severity: 'ALERT', kind: 'claim_alert', ...alert }))
  const hook = (process.env.PRIMPY_ALERT_WEBHOOK_URL || '').trim()
  if (hook) {
    await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(alert),
    }).catch(() => {
      console.error(JSON.stringify({ kind: 'claim_alert_webhook_failed', type: alert.type }))
    })
  }
  return { emitted: true, alert }
}

/**
 * GET ?id=<venueId> → { movedTo: "<owner's venue id>" | null }. The site's Worker (worker/venueRedirect.js) uses it to
 * 301 old links to a claimed listing. Public, and returns only the id of a public page.
 */
export const primpy_venueRedirect = onRequest({ region: 'europe-west2', maxInstances: 5 }, async (req, res) => {
  if (req.method !== 'GET') {
    res.set('Allow', 'GET')
    res.status(405).json({ error: 'Method not allowed. Use GET.' })
    return
  }
  const movedTo = await claimedVenueRedirect(req.query.id, async (id) => {
    const snap = await db.doc(`users/${id}`).get()
    return snap.exists ? snap.data() : null
  })
  res.set('Cache-Control', 'public, max-age=300')
  res.json({ movedTo })
})

/** Record a safe telemetry event whenever a claim request doc is saved to Firestore. */
export const primpy_onClaimRequestCreated = onDocumentCreated(
  { document: `${CLAIM_REQUESTS}/{requestId}`, region: 'europe-west2', secrets: [RESEND_API_KEY] },
  async (event) => {
    if (!event.data) return
    const requestId = event.params.requestId
    const data = event.data.data() || {}
    let supportRef = normalizeSupportRef(data.supportRef)
    if (!supportRef) {
      supportRef = generateSupportRef()
      await event.data.ref.set({ supportRef }, { merge: true }).catch(() => {})
    }
    await recordClaimEvent({
      stage: 'request_saved',
      outcome: 'ok',
      supportRef,
      requestId,
      venueId: typeof data.venueId === 'string' ? data.venueId : null,
      status: typeof data.status === 'string' ? data.status : 'pending',
    })
    try {
      await autoApproveClaim(event.data.ref, requestId, supportRef)
    } catch (e) {
      // Left in the admin queue as an ordinary pending request.
      console.error(JSON.stringify({ kind: 'claim_auto_approve_failed', requestId, supportRef, message: String(e?.message || e).slice(0, 200) }))
    }
  },
)

/**
 * Approve a fresh claim request at once when the claimant's verified email is on the venue's own
 * website domain (claimAutoApprove.js). Otherwise it stays pending for an admin.
 */
async function autoApproveClaim(reqRef, requestId, supportRef) {
  const first = (await reqRef.get()).data() || {}
  const venueId = typeof first.venueId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(first.venueId) ? first.venueId : ''
  if (!venueId) return
  let claimant = null
  if (typeof first.uid === 'string' && first.uid) {
    try {
      const u = await getAuth().getUser(first.uid)
      claimant = { email: u.email || '', emailVerified: u.emailVerified === true }
    } catch { /* deleted user: not auto-approved */ }
  }
  const venueRef = db.doc(`users/${venueId}`)
  const rawToken = generatePreviewToken()
  const outcome = await db.runTransaction(async (tx) => {
    const [r, v] = [await tx.get(reqRef), await tx.get(venueRef)]
    const request = r.data()
    const venue = v.exists ? v.data() : null
    const decision = autoApproveDecision({ request, venue, claimant })
    if (!decision.auto) {
      tx.update(reqRef, { autoApproval: { approved: false, reason: decision.reason } })
      return { decision, request, venue }
    }
    const approval = buildApproval({ requestId, rawToken, reviewerUid: AUTO_REVIEWER, supportRef })
    tx.set(venueRef, approval.venuePatch, { merge: true })
    tx.set(reqRef, {
      ...approval.requestPatch,
      autoApproved: true,
      autoApprovedAt: approval.requestPatch.reviewedAt,
      autoApproval: { approved: true, reason: 'email_domain_matches_website', domain: decision.domain },
    }, { merge: true })
    return { decision, request, venue, approval }
  })
  if (!outcome.approval) return
  await recordClaimEvent({ stage: 'admin_review', outcome: 'ok', supportRef, requestId, venueId, reviewerUid: AUTO_REVIEWER, status: 'approved' })
  await sendClaimLink({
    reqRef, request: outcome.request, venue: outcome.venue, venueId, requestId, rawToken,
    expiresAt: outcome.approval.expiresAt, supportRef, tokenHash: outcome.approval.venuePatch.ownerClaimTokenHash,
  })
}

/**
 * Safe telemetry endpoint called by the browser if saving a `venue_claim_requests` doc fails.
 * Accepts ONLY { supportRef, venueId, errorCode } (never PII) and alerts on repeated failures.
 */
export const primpy_recordClaimSubmitFailure = onCall({ region: 'europe-west2' }, async (req) => {
  const parsed = parseSubmitFailureInput(req.data)
  if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.message)
  const { supportRef, venueId, errorCode } = parsed.value
  const nowMs = Date.now()
  const nowIso = new Date(nowMs).toISOString()

  await recordClaimEvent({
    stage: 'form_submit',
    outcome: 'failed',
    supportRef,
    venueId,
    errorCode,
    timestamp: nowIso,
  })

  // Check for repeated submit failures within the rolling window and alert if threshold is reached.
  try {
    const sinceIso = new Date(nowMs - SUBMIT_FAILURE_WINDOW_MS).toISOString()
    const snap = await db
      .collection(CLAIM_EVENTS_COLLECTION)
      .where('stage', '==', 'form_submit')
      .where('outcome', '==', 'failed')
      .where('timestamp', '>=', sinceIso)
      .limit(50)
      .get()
    const alert = evaluateSubmitFailureAlert(snap.docs.map((d) => d.data()), nowMs)
    if (alert) {
      const bucket = Math.floor(nowMs / SUBMIT_FAILURE_WINDOW_MS)
      await emitClaimAlert(alert, { dedupeId: `submit_failures_${bucket}` })
    }
  } catch {
    console.error(JSON.stringify({ kind: 'claim_submit_failure_alert_check_failed', supportRef }))
  }

  return { recorded: true, supportRef, errorCode }
})

/**
 * Email the claimant their claim link (admin approval or auto-approval) and record the outcome on
 * the request. Never throws: a failed send is recorded and raises a claim alert.
 */
async function sendClaimLink({ reqRef, request, venue, venueId, requestId, rawToken, expiresAt, supportRef, tokenHash }) {
  const url = claimUrl(SITE_URL, venueId, rawToken)
  const nowIso = new Date().toISOString()
  let emailed = false
  let emailStatus = 'failed'
  let emailProviderId = null
  try {
    const mail = claimLinkEmail({
      venueName: venue.shopName || request.venueName,
      claimantName: request.claimantName,
      url,
      expiresAt,
      supportRef,
    })
    const sent = await sendEmail({
      apiKey: RESEND_API_KEY.value(),
      from: EMAIL_FROM,
      idempotencyKey: `primpy-claim-${requestId}-${tokenHash.slice(0, 16)}`,
      to: request.claimantEmail,
      tags: [
        { name: 'support_ref', value: supportRef },
        { name: 'request_id', value: requestId },
      ],
      ...mail,
    })
    if (sent?.skipped) {
      emailStatus = 'skipped'
      emailed = false
    } else {
      emailStatus = 'accepted'
      emailProviderId = typeof sent?.id === 'string' ? sent.id : null
      emailed = true
    }
    await reqRef.set(
      {
        emailStatus,
        emailProviderId,
        emailUpdatedAt: nowIso,
        emailErrorCode: null,
      },
      { merge: true },
    )
    await recordClaimEvent({
      stage: 'email_send',
      outcome: emailed ? 'ok' : 'skipped',
      supportRef,
      requestId,
      venueId,
      emailStatus,
      emailProviderId,
    })
  } catch {
    emailStatus = 'failed'
    emailed = false
    await reqRef.set(
      {
        emailStatus: 'failed',
        emailUpdatedAt: nowIso,
        emailErrorCode: 'EMAIL_SEND_FAILED',
      },
      { merge: true },
    )
    await recordClaimEvent({
      stage: 'email_send',
      outcome: 'failed',
      supportRef,
      requestId,
      venueId,
      emailStatus: 'failed',
      errorCode: 'EMAIL_SEND_FAILED',
    })
    await emitClaimAlert({
      type: 'CLAIM_EMAIL_FAILED',
      severity: 'error',
      supportRef,
      requestId,
      venueId,
      emailStatus: 'failed',
      errorCode: 'EMAIL_SEND_FAILED',
    })
  }
  return { url, emailed, emailStatus }
}

/**
 * Admin-only: approve (issue + email a claim link) or reject a `venue_claim_requests` doc.
 * Returns { status, supportRef, claimUrl?, expiresAt?, emailed?, emailStatus? }.
 */
export const primpy_reviewVenueClaim = onCall({ region: 'europe-west2', secrets: [RESEND_API_KEY] }, async (req) => {
  const uid = signedInCustomer(req)
  // Only a Firebase Auth custom claim counts: `role: 'admin'` on users/{uid} is a venue role and is
  // owner-writable, so it must never grant team powers. Set the claim with the Admin SDK:
  //   getAuth().setCustomUserClaims(uid, { admin: true })
  if (req.auth?.token?.admin !== true) {
    throw new HttpsError('permission-denied', 'Only Primpy admins can review claim requests.')
  }
  const input = parseReviewInput(req.data)
  if (!input.ok) throw new HttpsError('invalid-argument', input.message)
  const { requestId, decision, note } = input.value

  const reqRef = db.collection(CLAIM_REQUESTS).doc(requestId)
  const reqSnap = await reqRef.get()
  const request = reqSnap.exists ? reqSnap.data() : null
  const venueId = typeof request?.venueId === 'string' && !request.venueId.includes('/') ? request.venueId : ''
  const venueRef = venueId ? db.doc(`users/${venueId}`) : null
  const venueSnap = venueRef ? await venueRef.get() : null
  const venue = venueSnap?.exists ? venueSnap.data() : null

  const state = reviewState(request, venue, decision)
  if (!state.ok) throw new HttpsError(state.code, state.message)

  const supportRef = normalizeSupportRef(request.supportRef) || generateSupportRef()

  if (decision === 'reject') {
    await reqRef.set(buildRejection({ reviewerUid: uid, supportRef, note }), { merge: true })
    await recordClaimEvent({
      stage: 'admin_review',
      outcome: 'ok',
      supportRef,
      requestId,
      venueId,
      reviewerUid: uid,
      status: 'rejected',
    })
    return { status: 'rejected', supportRef }
  }

  const rawToken = generatePreviewToken()
  const { venuePatch, requestPatch, expiresAt } = buildApproval({
    requestId,
    rawToken,
    reviewerUid: uid,
    supportRef,
    note,
  })
  await venueRef.set(venuePatch, { merge: true })
  await reqRef.set(requestPatch, { merge: true })
  await recordClaimEvent({
    stage: 'admin_review',
    outcome: 'ok',
    supportRef,
    requestId,
    venueId,
    reviewerUid: uid,
    status: 'approved',
  })

  const { url, emailed, emailStatus } = await sendClaimLink({ reqRef, request, venue, venueId, requestId, rawToken, expiresAt, supportRef, tokenHash: venuePatch.ownerClaimTokenHash })
  return { status: 'approved', supportRef, claimUrl: url, expiresAt, emailed, emailStatus }
})

/**
 * Claimant: move an approved imported listing onto the signed-in user's own `users/{uid}` doc.
 * The user must be signed in with the email given in the claim request.
 */
export const primpy_claimListedVenue = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  const email = typeof req.auth?.token?.email === 'string' ? req.auth.token.email : ''
  const input = parseClaimInput(req.data)
  if (!input.ok) throw new HttpsError('invalid-argument', input.message)
  const { venueId, token } = input.value
  if (venueId === uid) throw new HttpsError('failed-precondition', 'You already manage this venue.')

  const listingRef = db.doc(`users/${venueId}`)
  const userRef = db.doc(`users/${uid}`)
  const nowIso = new Date().toISOString()

  const result = await db.runTransaction(async (tx) => {
    const [listingSnap, userSnap] = await Promise.all([tx.get(listingRef), tx.get(userRef)])
    const listing = listingSnap.exists ? listingSnap.data() : null
    const requestId = typeof listing?.ownerClaimRequestId === 'string' ? listing.ownerClaimRequestId : ''
    const reqRef = requestId && !requestId.includes('/') ? db.collection(CLAIM_REQUESTS).doc(requestId) : null
    const reqSnap = reqRef ? await tx.get(reqRef) : null
    const request = reqSnap?.exists ? reqSnap.data() : null
    const supportRef =
      normalizeSupportRef(request?.supportRef) || normalizeSupportRef(listing?.ownerClaimSupportRef) || null

    const state = listedClaimState(venueId, listing, request, token, { uid, email })
    if (!state.ok) {
      if (state.reason === 'already-yours') {
        return { venueId: uid, shopName: String(listing?.shopName || 'Your venue'), already: true, requestId, supportRef }
      }
      // Never 'not-found' from a callable here (the web app reads it as "not deployed").
      throw new HttpsError(state.reason === 'wrong-account' ? 'permission-denied' : 'failed-precondition', state.message)
    }

    const userData = userSnap.exists ? userSnap.data() : {}
    if (
      ['barber', 'admin'].includes(userData?.role) &&
      Array.isArray(userData?.barberServices) &&
      userData.barberServices.length > 0
    ) {
      throw new HttpsError(
        'failed-precondition',
        `This account already manages "${userData.shopName || 'another venue'}". Sign up with a new account to claim "${listing.shopName || 'this venue'}".`,
      )
    }

    const patch = { ...buildClaimedProfilePatch(listing, venueId, userData, nowIso), claimedFromListingId: venueId }
    tx.set(userRef, patch, { merge: true })
    const listingPatch = buildListingClaimedPatch(uid, nowIso)
    for (const f of OWNER_CLAIM_FIELDS) listingPatch[f] = FieldValue.delete()
    tx.set(listingRef, listingPatch, { merge: true })
    tx.set(reqRef, { status: 'claimed', claimedAt: nowIso, claimedBy: uid }, { merge: true })
    return { venueId: uid, shopName: String(patch.shopName || 'Your venue'), already: false, requestId, supportRef }
  })

  if (!result.already) {
    await recordClaimEvent({
      stage: 'claim_completed',
      outcome: 'ok',
      supportRef: result.supportRef,
      requestId: result.requestId,
      venueId,
      status: 'claimed',
    })
    // Bookings made against the imported listing follow it to the owner's account (best effort).
    try {
      const appts = await db.collection('appointments').where('barberId', '==', venueId).limit(450).get()
      if (!appts.empty) {
        const batch = db.batch()
        appts.docs.forEach((d) => batch.update(d.ref, { barberId: uid }))
        await batch.commit()
      }
    } catch {
      console.error(JSON.stringify({ kind: 'claim_move_bookings_failed', venueId, supportRef: result.supportRef }))
    }
  }
  return { venueId: result.venueId, shopName: result.shopName, already: result.already, supportRef: result.supportRef }
})

/**
 * Signed Resend webhook handler (also exposed at `POST /api/webhooks/resend` via Worker).
 * Tracks claim email delivery (`accepted`, `delivered`, `bounced`, `complained`, `failed`)
 * and emits PII-free alerts on bounced / failed emails.
 */
export const primpy_resendWebhook = onRequest(
  { region: 'europe-west2', secrets: [RESEND_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST')
      res.status(405).json({ error: 'Method not allowed. Use POST.' })
      return
    }
    const rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}))
    const ok = verifyResendSignature({
      svixId: req.get('svix-id'),
      svixTimestamp: req.get('svix-timestamp'),
      svixSignature: req.get('svix-signature'),
      rawBody,
      secret: RESEND_WEBHOOK_SECRET.value(),
    })
    if (!ok) {
      res.status(401).json({ error: 'Invalid webhook signature.' })
      return
    }

    const parsed = parseResendWebhookEvent(req.body)
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error })
      return
    }
    if (parsed.ignored) {
      res.status(200).json({ ok: true, ignored: true })
      return
    }

    const ev = parsed.event
    let reqRef = ev.requestId ? db.collection(CLAIM_REQUESTS).doc(ev.requestId) : null
    let reqSnap = reqRef ? await reqRef.get() : null
    if (!reqSnap?.exists) {
      const byProv = await db.collection(CLAIM_REQUESTS).where('emailProviderId', '==', ev.emailProviderId).limit(1).get()
      if (!byProv.empty) {
        reqSnap = byProv.docs[0]
        reqRef = reqSnap.ref
      }
    }
    if (!reqSnap?.exists) {
      // Non-claim email (e.g. booking alert): acknowledge cleanly without logging PII.
      res.status(200).json({ ok: true, matched: false })
      return
    }

    const reqData = reqSnap.data() || {}
    const requestId = reqSnap.id
    const venueId = typeof reqData.venueId === 'string' ? reqData.venueId : null
    const supportRef = normalizeSupportRef(reqData.supportRef) || ev.supportRef || null

    await reqRef.set(
      {
        emailStatus: ev.emailStatus,
        emailProviderId: ev.emailProviderId,
        emailUpdatedAt: ev.createdAt,
        emailErrorCode: ev.errorCode || null,
      },
      { merge: true },
    )

    await recordClaimEvent({
      stage: 'email_delivery',
      outcome: ALERT_EMAIL_STATUSES.has(ev.emailStatus) ? 'failed' : 'ok',
      supportRef,
      requestId,
      venueId,
      emailStatus: ev.emailStatus,
      emailProviderId: ev.emailProviderId,
      errorCode: ev.errorCode,
    })

    if (ALERT_EMAIL_STATUSES.has(ev.emailStatus)) {
      const alertType = ev.emailStatus === 'bounced' ? 'CLAIM_EMAIL_BOUNCED' : 'CLAIM_EMAIL_FAILED'
      await emitClaimAlert(
        {
          type: alertType,
          severity: 'error',
          supportRef,
          requestId,
          venueId,
          emailStatus: ev.emailStatus,
          emailProviderId: ev.emailProviderId,
          errorCode: ev.errorCode,
        },
        { dedupeId: `email_${ev.emailStatus}_${ev.emailProviderId}` },
      )
    }

    res.status(200).json({ ok: true, matched: true, emailStatus: ev.emailStatus, supportRef })
  },
)

/** Scheduled check for pending claim requests stuck longer than 48 hours. */
/**
 * Revoke an approved or completed claim so the listing can be claimed again (claimAutoApprove.js
 * buildRevocation). Used by the digest's revoke link and the admin claims page.
 */
async function revokeClaim(requestId, reviewerUid) {
  const reqRef = db.collection(CLAIM_REQUESTS).doc(requestId)
  const nowIso = new Date().toISOString()
  const result = await db.runTransaction(async (tx) => {
    const r = await tx.get(reqRef)
    const request = r.exists ? r.data() : null
    const venueId = typeof request?.venueId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(request.venueId) ? request.venueId : ''
    if (!venueId) return { ok: false, status: request?.status || 'missing' }
    const venueRef = db.doc(`users/${venueId}`)
    const claimantId = typeof request.claimedBy === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(request.claimedBy) ? request.claimedBy : ''
    const claimantRef = claimantId ? db.doc(`users/${claimantId}`) : null
    const v = await tx.get(venueRef)
    const c = claimantRef ? await tx.get(claimantRef) : null
    const plan = buildRevocation({ requestId, request, venue: v.exists ? v.data() : null, claimantDoc: c?.exists ? c.data() : null, reviewerUid, nowIso })
    if (!plan) return { ok: false, status: request.status }
    tx.set(reqRef, plan.requestPatch, { merge: true })
    if (plan.venuePatch) {
      const patch = { ...plan.venuePatch }
      for (const f of plan.venueDelete) patch[f] = FieldValue.delete()
      tx.set(venueRef, patch, { merge: true })
    }
    if (plan.claimantPatch && claimantRef) tx.set(claimantRef, plan.claimantPatch, { merge: true })
    return { ok: true, venueId, moveBookingsFrom: plan.moveBookingsFrom, supportRef: normalizeSupportRef(request.supportRef) }
  })
  if (result.ok && result.moveBookingsFrom) {
    // Bookings that followed the claim go back to the listing (best effort, like the claim itself).
    try {
      const appts = await db.collection('appointments').where('barberId', '==', result.moveBookingsFrom).limit(450).get()
      if (!appts.empty) {
        const batch = db.batch()
        appts.docs.forEach((d) => batch.update(d.ref, { barberId: result.venueId }))
        await batch.commit()
      }
    } catch {
      console.error(JSON.stringify({ kind: 'claim_revoke_move_bookings_failed', venueId: result.venueId, supportRef: result.supportRef }))
    }
  }
  if (result.ok) {
    await recordClaimEvent({ stage: 'admin_review', outcome: 'ok', supportRef: result.supportRef, requestId, venueId: result.venueId, reviewerUid, status: 'revoked' })
  }
  return result
}

/** Admin claims page: { requestId } → { revoked, status }. Admin custom claim only. */
export const primpy_revokeVenueClaim = onCall({ region: 'europe-west2' }, async (req) => {
  const uid = signedInCustomer(req)
  if (req.auth?.token?.admin !== true) throw new HttpsError('permission-denied', 'Only Primpy admins can revoke claims.')
  const requestId = typeof req.data?.requestId === 'string' ? req.data.requestId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new HttpsError('invalid-argument', 'Missing or invalid requestId.')
  const r = await revokeClaim(requestId, uid)
  if (!r.ok) throw new HttpsError('failed-precondition', `This request is ${r.status}; there is nothing to revoke.`)
  return { revoked: true, status: 'revoked' }
})

const pageHtml = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="font-family:Helvetica,Arial,sans-serif;max-width:480px;margin:40px auto;padding:0 20px;color:#1d2b2a"><h2 style="color:#0f766e">Primpy</h2>${body}</body></html>`

/**
 * The digest's revoke link. GET only shows a page with one Revoke button (mail scanners open
 * links, so opening the link must never change anything); pressing it POSTs and revokes.
 */
export const primpy_revokeAutoClaim = onRequest({ region: 'europe-west2', secrets: [CLAIM_REVOKE_SECRET], maxInstances: 5 }, async (req, res) => {
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex')
  const params = req.method === 'POST' ? (req.body || {}) : req.query
  const check = verifyRevoke(CLAIM_REVOKE_SECRET.value(), { r: params.r, e: params.e, s: params.s })
  if (!check.ok) {
    res.status(400).type('html').send(pageHtml('Link not valid', `<p>This revoke link is ${check.reason === 'expired' ? 'out of date' : 'not valid'}. Revoke the claim from the admin claims page instead.</p>`))
    return
  }
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  if (req.method === 'GET') {
    const snap = await db.collection(CLAIM_REQUESTS).doc(check.requestId).get()
    const d = snap.data() || {}
    res.type('html').send(pageHtml('Revoke claim', `<p>Revoke <b>${esc(d.claimantName || 'this person')}</b>'s claim on <b>${esc(d.venueName || 'this venue')}</b>? Their link stops working, and if they already claimed it the listing goes back to unclaimed.</p>
<p>Status now: <b>${esc(d.status || 'unknown')}</b></p>
<form method="post"><input type="hidden" name="r" value="${esc(params.r)}"><input type="hidden" name="e" value="${esc(params.e)}"><input type="hidden" name="s" value="${esc(params.s)}">
<button type="submit" style="background:#b42318;color:#fff;border:0;padding:12px 20px;border-radius:10px;font-weight:700;font-size:16px">Revoke claim</button></form>`))
    return
  }
  if (req.method !== 'POST') {
    res.set('Allow', 'GET, POST').status(405).send('Method not allowed')
    return
  }
  const r = await revokeClaim(check.requestId, 'digest-revoke-link')
  res.type('html').send(pageHtml('Claim revoked', r.ok ? '<p>Revoked. The listing can be claimed again.</p>' : `<p>Nothing to revoke: this request is ${esc(r.status)}.</p>`))
})

/**
 * Daily: email the Primpy team (PRIMPY_CLAIM_DIGEST_TO, comma-separated) the claims auto-approved
 * in the last 24 hours, each with a revoke link. Nothing is sent on a day without any.
 */
export const primpy_autoClaimDigest = supplyOnSchedule(
  { schedule: 'every day 08:13', timeZone: 'Europe/London', region: 'europe-west2', secrets: [RESEND_API_KEY, CLAIM_REVOKE_SECRET] },
  async () => {
    const to = String(process.env.PRIMPY_CLAIM_DIGEST_TO || '').split(',').map((x) => x.trim()).filter(Boolean)
    const nowMs = Date.now()
    const since = new Date(nowMs - 86_400_000).toISOString()
    const snap = await db.collection(CLAIM_REQUESTS).where('autoApprovedAt', '>=', since).limit(200).get()
    if (snap.empty) return
    if (!to.length) {
      console.error(JSON.stringify({ severity: 'ALERT', kind: 'claim_digest_no_recipients', count: snap.size }))
      return
    }
    const items = snap.docs.map((d) => {
      const x = d.data()
      return {
        requestId: d.id, venueId: x.venueId, venueName: x.venueName, claimantName: x.claimantName, claimantEmail: x.claimantEmail,
        domain: x.autoApproval?.domain || '', status: x.status, at: x.autoApprovedAt,
        revokeUrl: revokeUrl(`${FUNCTIONS_URL}/primpy_revokeAutoClaim`, CLAIM_REVOKE_SECRET.value(), d.id, nowMs),
      }
    })
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const mail = digestEmail(items, { day, adminUrl: `${SITE_URL}/admin/claims` })
    for (const [i, addr] of to.entries()) {
      await sendEmail({ apiKey: RESEND_API_KEY.value(), from: EMAIL_FROM, to: addr, idempotencyKey: `primpy-claim-digest-${day}-${i}`, ...mail })
        .catch((e) => console.error(JSON.stringify({ kind: 'claim_digest_send_failed', message: String(e?.message || e).slice(0, 200) })))
    }
  },
)

export const primpy_checkStuckClaims = supplyOnSchedule(
  { schedule: 'every 6 hours', region: 'europe-west2' },
  async () => {
    const snap = await db.collection(CLAIM_REQUESTS).where('status', '==', 'pending').limit(200).get()
    const nowMs = Date.now()
    const dayBucket = new Date(nowMs).toISOString().slice(0, 10)
    const alerts = findStuckPendingClaimAlerts(
      snap.docs.map((d) => ({ id: d.id, ...d.data() })),
      nowMs,
    )
    for (const alert of alerts) {
      await emitClaimAlert(alert, { dedupeId: `stuck_${alert.requestId}_${dayBucket}` })
    }
  },
)
/* ---------- end SUPPLY ---------- */

/* ---------- LOYALTY (agent LOYALTY): Primpy Rewards points + Refer a friend credit ----------
 * Logic in loyalty.js. Ledger/summary docs are written only here (Admin SDK).
 * Redemption is not built: see redeemReward() in loyalty.js, TODO(spotslots-voucher). */
import { onDocumentWritten as loyaltyOnWritten } from 'firebase-functions/v2/firestore'
import { onSchedule as loyaltyOnSchedule } from 'firebase-functions/v2/scheduler'
import { randomInt as loyaltyRandomInt } from 'node:crypto'
import {
  COL as LOYALTY_COL,
  LOYALTY,
  LoyaltyError,
  appointmentOutcome,
  claimReferral,
  ensureReferralCode,
  isEligible as loyaltyEligible,
  ledgerId as loyaltyLedgerId,
  sweepDateRange,
  syncAppointmentLoyalty,
} from './loyalty.js'

const loyaltyHttps = (e) => (e instanceof LoyaltyError ? new HttpsError(e.code, e.message) : e)
const cryptoRand = () => loyaltyRandomInt(0, 1 << 30) / (1 << 30)

/** Earn on completion, reverse on cancel / refund / delete. Idempotent (ledger ids per appointment). */
export const primpy_loyaltyOnAppointmentWritten = loyaltyOnWritten(
  { document: 'appointments/{apptId}', region: 'europe-west2' },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null
    const after = event.data?.after?.exists ? event.data.after.data() : null
    if (!loyaltyEligible(before) && !loyaltyEligible(after)) return
    try {
      await syncAppointmentLoyalty(db, event.params.apptId, after)
    } catch (err) {
      console.error(`[primpy] loyalty sync failed for ${event.params.apptId}`, err)
      throw err // let the platform retry if retries are enabled
    }
  },
)

/** Bookings complete by the clock passing, which writes nothing: award those every hour. */
export const primpy_loyaltySweep = loyaltyOnSchedule(
  { schedule: 'every 60 minutes', region: 'europe-west2', timeZone: 'Europe/London' },
  async () => {
    const { from, to } = sweepDateRange()
    // Single-field range on `date` (no composite index); status/source filtered here.
    const snap = await db.collection('appointments').where('date', '>=', from).where('date', '<=', to).get()
    const now = new Date()
    const due = snap.docs.filter((d) => {
      const a = d.data()
      return loyaltyEligible(a) && appointmentOutcome(a, now) === 'completed'
    })
    if (!due.length) return
    const earned = await db.getAll(...due.map((d) => db.doc(`${LOYALTY_COL.ledger}/${loyaltyLedgerId(d.id, 'earn')}`)))
    let n = 0
    for (let i = 0; i < due.length; i++) {
      if (earned[i].exists) continue
      try {
        await syncAppointmentLoyalty(db, due[i].id, due[i].data(), { now })
        n++
      } catch (err) {
        console.error(`[primpy] loyalty sweep failed for ${due[i].id}`, err)
      }
    }
    if (n) console.log(`[primpy] loyalty sweep awarded ${n} booking(s)`)
  },
)

/** The signed-in user's referral code (created on first call) and referral totals. */
export const primpy_myReferral = onCall({ region: 'europe-west2' }, async (req) => {
  if (!req.auth || req.auth.token?.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('unauthenticated', 'Log in to invite friends.')
  try {
    const { code, account } = await ensureReferralCode(db, req.auth.uid, { rand: cryptoRand })
    return {
      code,
      referralCount: Number(account.referralCount) || 0,
      referralRewardedCount: Number(account.referralRewardedCount) || 0,
      creditPence: Number(account.creditPence) || 0,
      rewardPence: LOYALTY.referralCreditPence,
    }
  } catch (e) {
    throw loyaltyHttps(e)
  }
})

/** Called once by the web app after sign-up when the visitor arrived with ?ref=CODE. */
export const primpy_claimReferral = onCall({ region: 'europe-west2' }, async (req) => {
  if (!req.auth || req.auth.token?.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('unauthenticated', 'Log in to use an invite code.')
  try {
    const authUser = await getAuth().getUser(req.auth.uid)
    const claimerCreatedMs = Date.parse(authUser.metadata.creationTime)
    return await claimReferral(db, req.auth.uid, req.data?.code, { claimerCreatedMs })
  } catch (e) {
    throw loyaltyHttps(e)
  }
})
/* ---------- end LOYALTY ---------- */

/* ---------- REVIEWS agent: keep each venue's rating summary in step with `reviews` ---------- */
import { onDocumentWritten as reviewsOnWritten } from 'firebase-functions/v2/firestore'
import { ratingChanged, recomputeVenueRating, venuesAffected } from './reviews.js'

/** Any review create / update / delete recomputes barberAverageRating + barberReviewCount (idempotent). */
export const primpy_onReviewWritten = reviewsOnWritten(
  { document: 'reviews/{reviewId}', region: 'europe-west2' },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null
    const after = event.data?.after?.exists ? event.data.after.data() : null
    if (!ratingChanged(before, after)) return
    for (const venueId of venuesAffected(before, after)) {
      const res = await recomputeVenueRating(db, venueId)
      console.log(`[primpy] review ${event.params.reviewId} → venue ${venueId}`, res)
    }
  },
)
/* ---------- end REVIEWS ---------- */

/* ---------- APP: push notifications (booking reminders, last-minute slots) — logic in push.js ---------- */
import { onSchedule as pushOnSchedule } from 'firebase-functions/v2/scheduler'
import { getMessaging } from 'firebase-admin/messaging'
import {
  OFFERS_PER_VENUE_PER_DAY,
  PushRequestError,
  canSendForVenue,
  collectTokens,
  dueReminders,
  lastMinuteMessage,
  offerLogId,
  offerRecipients,
  parseLastMinuteRequest,
  reminderMessage,
  reminderQueryDates,
  sendToUser,
  slotKey,
} from './push.js'

/** Private, owner-only push doc: { pushTokens, marketingPush } (users/{uid} itself is readable by any signed-in user). */
const pushDocPath = (uid) => `users/${uid}/private/push`

/** Delete tokens FCM reported as unregistered/invalid. */
async function pruneTokens(uid, deadIds) {
  if (!deadIds.length) return
  const patch = Object.fromEntries(deadIds.map((id) => [`pushTokens.${id}`, FieldValue.delete()]))
  await db.doc(pushDocPath(uid)).update(patch).catch((e) => console.warn(`[primpy] prune tokens ${uid}`, e))
}

/**
 * Every 15 min: push a reminder ~24h and ~2h before each upcoming booking to the customer's devices.
 * Each (booking, kind) is claimed in a transaction (remindersSent.<kind> = slot) before sending, so overlapping
 * runs never double-send; a failed send releases the claim for the next run. Bookings whose customer has no
 * push tokens are never written to (appointments are shared with Snip).
 */
export const primpy_sendBookingReminders = pushOnSchedule(
  { schedule: 'every 15 minutes', timeZone: 'Europe/London', region: 'europe-west2', timeoutSeconds: 300 },
  async () => {
    const now = Date.now()
    const snap = await db.collection('appointments').where('date', 'in', reminderQueryDates(new Date(now))).get()
    const users = new Map()
    const userDoc = async (uid) => {
      if (!users.has(uid)) users.set(uid, db.doc(pushDocPath(uid)).get().then((s) => (s.exists ? s.data() : {})).catch(() => ({})))
      return users.get(uid)
    }
    const messaging = getMessaging()
    let sent = 0
    for (const d of snap.docs) {
      const appt = d.data()
      for (const kind of dueReminders(appt, now)) {
        const user = await userDoc(appt.customerId)
        if (!collectTokens(user).length) continue
        const key = slotKey(appt)
        const claimed = await db.runTransaction(async (tx) => {
          const s = await tx.get(d.ref)
          if (!s.exists || s.get(`remindersSent.${kind}`) === key || !dueReminders(s.data(), now).includes(kind)) return false
          tx.update(d.ref, { [`remindersSent.${kind}`]: key })
          return true
        })
        if (!claimed) continue
        try {
          const r = await sendToUser({ messaging, userDoc: user, message: reminderMessage(kind, d.id, appt, now), site: SITE_URL })
          sent += r.sent
          await pruneTokens(appt.customerId, r.deadIds)
        } catch (err) {
          await d.ref.update({ [`remindersSent.${kind}`]: FieldValue.delete() }).catch(() => {})
          console.error(`[primpy] ${kind} reminder failed for ${d.id}`, err)
        }
      }
    }
    console.log(`[primpy] reminders: ${snap.size} bookings checked, ${sent} notifications sent`)
  },
)

/**
 * Last-minute slot offer → past customers of the venue who opted in (users/{uid}/private/push.marketingPush == true).
 * Caller: the venue itself or a custom-claim admin. One send per slot, at most OFFERS_PER_VENUE_PER_DAY a day.
 * No venue UI calls this yet (call it from the Firebase shell or a future dashboard button).
 * Data: { venueId, date: 'YYYY-MM-DD', time: 'HH:MM', treatmentName?, discountText? }
 */
export const primpy_sendLastMinuteSlot = onCall({ region: 'europe-west2' }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in first.')
  try {
    const input = parseLastMinuteRequest(req.data)
    const venueSnap = await db.doc(`users/${input.venueId}`).get()
    const venue = venueSnap.exists ? venueSnap.data() : null
    if (!venue || !['barber', 'admin'].includes(venue.role)) throw new PushRequestError('failed-precondition', 'Venue not found.')
    if (!canSendForVenue(req.auth, input.venueId, venue)) throw new PushRequestError('permission-denied', 'Only the venue can send offers for its slots.')

    // primpyPushLog has no client access (rules catch-all denies it).
    const logRef = db.collection('primpyPushLog').doc(offerLogId(input))
    const today = new Date().toISOString().slice(0, 10)
    await db.runTransaction(async (tx) => {
      const [slot, todays] = await Promise.all([
        tx.get(logRef),
        tx.get(db.collection('primpyPushLog').where('venueId', '==', input.venueId).where('day', '==', today)),
      ])
      if (slot.exists) throw new PushRequestError('already-exists', 'An offer for this slot was already sent.')
      if (todays.size >= OFFERS_PER_VENUE_PER_DAY) throw new PushRequestError('resource-exhausted', `At most ${OFFERS_PER_VENUE_PER_DAY} offers a day.`)
      tx.create(logRef, { venueId: input.venueId, day: today, date: input.date, time: input.time, by: req.auth.uid, at: FieldValue.serverTimestamp() })
    })

    const past = await db.collection('appointments').where('barberId', '==', input.venueId).select('customerId', 'userId').limit(2000).get()
    const ids = offerRecipients(past.docs.map((d) => d.data()), input.venueId)
    const message = lastMinuteMessage(venue, input)
    const messaging = getMessaging()
    let devices = 0
    let people = 0
    for (let i = 0; i < ids.length; i += 100) {
      const snaps = await db.getAll(...ids.slice(i, i + 100).map((id) => db.doc(pushDocPath(id))))
      for (const s of snaps) {
        const u = s.exists ? s.data() : null
        if (!u || u.marketingPush !== true) continue
        const r = await sendToUser({ messaging, userDoc: u, message, site: SITE_URL }).catch(() => ({ sent: 0, deadIds: [] }))
        if (r.sent) people++
        devices += r.sent
        await pruneTokens(s.ref.parent.parent.id, r.deadIds)
      }
    }
    await logRef.update({ people, devices })
    return { people, devices }
  } catch (e) {
    if (e instanceof PushRequestError) throw new HttpsError(e.code, e.message)
    throw e
  }
})
/* ---------- end APP ---------- */

/* ---------- PAYMENTS: Primpy card payments (Stripe TEST mode only) — rules in payments.js ----------
 * Off unless PRIMPY_PAYMENTS_ENABLED=true (functions/.env). Secrets (set "none" while switched off):
 *   firebase functions:secrets:set PRIMPY_STRIPE_SECRET_KEY --project currentlyremote-snip      (sk_test_… only)
 *   firebase functions:secrets:set PRIMPY_STRIPE_WEBHOOK_SECRET --project currentlyremote-snip  (whsec_…)
 * Server-only collections (no client rules needed; the catch-all denies them):
 *   primpyPayments/{paymentIntentId}  ledger: who/what/how much, booking id, captured/refunded, cancellation, payout
 *   primpyStripeCustomers/{uid}       the customer's Stripe customer id (saved cards)
 *   primpyConnectAccounts/{venueId}   the venue's Primpy Stripe Express account (payouts)
 *   primpyStripeEvents/{eventId}      webhook idempotency
 *   primpyVenueClients/{venueId}__{uid}  which payment was this client's first paid booking with the
 *                                     venue (the one that carries the new-client fee, feePolicy.js)
 */
import Stripe from 'stripe'
import { onSchedule as paymentsOnSchedule } from 'firebase-functions/v2/scheduler'
import { onDocumentUpdated as paymentsOnUpdated } from 'firebase-functions/v2/firestore'
import {
  APP_TAG,
  ATTEMPT_RE,
  CURRENCY,
  PI_RE,
  PM_RE,
  PaymentError,
  amountDue,
  assertTestKey,
  cardView,
  checkIntent,
  paymentIntentParams,
  paymentsEnabled,
  payoutAmounts,
  payoutDecision,
  refundDecision,
  refundedFields,
  toMajor,
  toMinor,
  webhookAction,
} from './payments.js'
import { createExpressAccount, createHostTransfer, createOnboardingLink } from './vendor/londonprojects-payments.js'

const STRIPE_SECRET_KEY = defineSecret('PRIMPY_STRIPE_SECRET_KEY')
const STRIPE_WEBHOOK_SECRET = defineSecret('PRIMPY_STRIPE_WEBHOOK_SECRET')
const PAYMENTS = 'primpyPayments'
const STRIPE_CUSTOMERS = 'primpyStripeCustomers'
const CONNECT_ACCOUNTS = 'primpyConnectAccounts'
const STRIPE_EVENTS = 'primpyStripeEvents'
const VENUE_CLIENTS = 'primpyVenueClients'
const venueClientRef = (venueId, uid) => db.doc(`${VENUE_CLIENTS}/${venueId}__${uid}`)

/**
 * Is this payment the client's first paid Primpy booking with the venue? Decided once, when the
 * venue is first paid for one of the client's bookings, and kept on a marker doc so it never
 * flips and two payouts can't both count as "first". A booking that was fully refunded never
 * reaches a payout, so it doesn't use up the client's first booking.
 */
async function claimNewClient(ledgerRef, ledger) {
  if (typeof ledger.newClient === 'boolean') return ledger.newClient
  const markerRef = venueClientRef(ledger.venueId, ledger.uid)
  return db.runTransaction(async (tx) => {
    const [l, m] = [await tx.get(ledgerRef), await tx.get(markerRef)]
    if (typeof l.get('newClient') === 'boolean') return l.get('newClient')
    const newClient = !m.exists || m.get('firstPaymentIntentId') === ledgerRef.id
    if (!m.exists) tx.create(markerRef, { venueId: ledger.venueId, uid: ledger.uid, firstPaymentIntentId: ledgerRef.id, at: FieldValue.serverTimestamp() })
    tx.update(ledgerRef, { newClient })
    return newClient
  })
}

/** What Stripe charged to take this payment (its balance transaction fee), cached on the ledger. */
async function cardFeeFor(stripe, ledgerRef, ledger) {
  if (Number.isInteger(ledger.cardFeeMinor)) return ledger.cardFeeMinor
  if (!ledger.chargeId) return 0
  const charge = await stripe.charges.retrieve(ledger.chargeId, { expand: ['balance_transaction'] })
  const fee = charge.balance_transaction && typeof charge.balance_transaction === 'object' ? charge.balance_transaction.fee : null
  if (!Number.isInteger(fee)) throw new Error('card fee not available yet')
  await ledgerRef.update({ cardFeeMinor: fee })
  return fee
}
const payOpts = { region: 'europe-west2', secrets: [STRIPE_SECRET_KEY] }
const stripeIdOf = (v) => (typeof v === 'string' ? v : v?.id ?? null)
const safeId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200 && !v.includes('/')

let stripeCache = { key: '', client: null }
/** Stripe client, or a refusal while the feature is off / the key isn't a test key. */
function stripeApi() {
  if (!paymentsEnabled()) throw new PaymentError('failed-precondition', 'Online payments are switched off.')
  const key = assertTestKey(STRIPE_SECRET_KEY.value())
  if (stripeCache.key !== key) {
    // The emulator uses fetch so it can go through a local HTTPS proxy (see rules-test/payments.emulator.test.mjs).
    const httpClient = process.env.FUNCTIONS_EMULATOR === 'true' ? Stripe.createFetchHttpClient() : undefined
    stripeCache = { key, client: new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: 'primpy-functions' }, ...(httpClient ? { httpClient } : {}) }) }
  }
  return stripeCache.client
}

/** HttpsError for the browser. Card declines carry Stripe's own (customer-safe) message. */
function asPayHttps(e, what) {
  if (e instanceof HttpsError) return e
  if (e instanceof PaymentError || e instanceof BookingError) return new HttpsError(e.code, e.message)
  if (e?.type === 'StripeCardError') return new HttpsError('failed-precondition', e.message || 'Your card was declined.')
  console.error(`[primpy] payments ${what} failed`, { type: e?.type, code: e?.code, message: e?.message })
  return new HttpsError('unavailable', 'Payments are unavailable right now. Please try again shortly.')
}

/** One Stripe customer per Primpy user (idempotent, so a double click can't make two). */
async function stripeCustomer(stripe, uid, { create = true } = {}) {
  const ref = db.doc(`${STRIPE_CUSTOMERS}/${uid}`)
  const snap = await ref.get()
  if (snap.exists && snap.get('customerId')) return snap.get('customerId')
  if (!create) return null
  let email
  try { email = (await getAuth().getUser(uid)).email || undefined } catch { /* no email */ }
  const c = await stripe.customers.create({ email, metadata: { app: APP_TAG, uid } }, { idempotencyKey: `primpy-customer-${uid}` })
  await ref.set({ customerId: c.id, createdAt: FieldValue.serverTimestamp() }, { merge: true })
  return c.id
}

async function bookableVenue(venueId, uid) {
  if (!safeId(venueId)) throw new BookingError('invalid-argument', 'Venue missing.')
  if (venueId === uid) throw new BookingError('failed-precondition', 'You can’t book your own venue.')
  const snap = await db.doc(`users/${venueId}`).get()
  const venue = snap.data()
  if (!snap.exists || !['barber', 'admin'].includes(venue.role)) throw new BookingError('failed-precondition', 'Venue not found.')
  // An outreach preview claimed but not yet published can't be booked, even by id.
  if (venue.publishState === 'draft') throw new BookingError('failed-precondition', 'Venue not found.')
  return venue
}

/**
 * Step 1 of a card booking: price it on the server and hold the card.
 * { venueId, treatmentIds, date, time, notes?, method: 'deposit'|'full', attemptId, paymentMethodId?, saveCard? }
 * → { paymentIntentId, clientSecret, amount, price }
 */
export const primpy_startBookingPayment = onCall(payOpts, async (req) => {
  const uid = signedInCustomer(req)
  const d = req.data ?? {}
  try {
    const stripe = stripeApi()
    checkSlot(d.date, d.time)
    if (typeof d.attemptId !== 'string' || !ATTEMPT_RE.test(d.attemptId)) throw new PaymentError('invalid-argument', 'Missing checkout id.')
    const venue = await bookableVenue(d.venueId, uid)
    const items = resolveTreatments(venue, d.treatmentIds)
    const priceMinor = toMinor(items.price)
    const amountMinor = amountDue(d.method, priceMinor, venue)
    // Early, unlocked look so nobody is asked to pay for a slot that has visibly gone. The real
    // check is inside the venue-day lock when the booking is written (finalizePayment).
    const sameDay = await db.collection('appointments').where('barberId', '==', d.venueId).where('date', '==', d.date).get()
    if (clashes(busyRanges(sameDay.docs.map((s) => ({ id: s.id, data: s.data() })), null, venueBlockedRanges(venue, d.date)), d.time, items.duration)) {
      throw new BookingError('already-exists', TAKEN)
    }
    // The customer pays exactly amountMinor (the listed price or the venue's deposit). Primpy's fee
    // comes out of the venue's payout; record what it is expected to be (feePolicy.js).
    const newClientAtCheckout = !(await venueClientRef(d.venueId, uid).get()).exists
    const feeQuote = payoutAmounts(amountMinor, { newClient: newClientAtCheckout })
    const customerId = await stripeCustomer(stripe, uid)
    let paymentMethodId = null
    if (d.paymentMethodId != null) {
      if (typeof d.paymentMethodId !== 'string' || !PM_RE.test(d.paymentMethodId)) throw new PaymentError('invalid-argument', 'Card not found.')
      const pm = await stripe.paymentMethods.retrieve(d.paymentMethodId)
      if (stripeIdOf(pm.customer) !== customerId) throw new PaymentError('permission-denied', 'Card not found.')
      paymentMethodId = pm.id
    }
    const pi = await stripe.paymentIntents.create(
      paymentIntentParams({
        amountMinor, priceMinor, method: d.method, uid, venueId: d.venueId,
        venueName: venue.shopName || venue.displayName, treatmentIds: items.serviceIds,
        date: d.date, time: d.time, customerId, paymentMethodId, saveCard: d.saveCard === true,
      }),
      { idempotencyKey: `primpy-pi-${uid}-${d.attemptId}` },
    )
    await db.doc(`${PAYMENTS}/${pi.id}`).set({
      app: APP_TAG, uid, venueId: d.venueId, method: d.method, amountMinor, priceMinor, currency: CURRENCY,
      treatmentIds: items.serviceIds, date: d.date, time: d.time,
      notes: typeof d.notes === 'string' ? d.notes.slice(0, 1000) : '',
      status: 'created', payoutStatus: 'none', capturedMinor: 0, refundedMinor: 0,
      newClientAtCheckout, feeQuote: { commissionMinor: feeQuote.commissionMinor, cardFee: 'stripe' },
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true })
    return { paymentIntentId: pi.id, clientSecret: pi.client_secret, amount: toMajor(amountMinor), price: items.price }
  } catch (e) {
    throw asPayHttps(e, 'start')
  }
})

/** Give the money back when the booking can't be made: drop the hold, or refund if it was taken. */
async function releasePayment(stripe, pi, ledgerRef, reason) {
  if (pi.status === 'requires_capture' || pi.status === 'requires_payment_method' || pi.status === 'requires_confirmation' || pi.status === 'requires_action') {
    await stripe.paymentIntents.cancel(pi.id, {}, { idempotencyKey: `primpy-cancel-${pi.id}` }).catch((e) => console.warn(`[primpy] cancel ${pi.id} failed`, e?.message))
  } else if (pi.status === 'succeeded') {
    await stripe.refunds.create({ payment_intent: pi.id, metadata: { app: APP_TAG, reason: 'booking_not_made' } }, { idempotencyKey: `primpy-release-${pi.id}` })
  }
  await ledgerRef.set({ status: 'released', releaseReason: String(reason).slice(0, 200), releasedAt: FieldValue.serverTimestamp() }, { merge: true })
}

/** Record a captured payment on the ledger and the booking (idempotent; never undoes a refund). */
async function markPaid(pi, apptId) {
  const ledgerRef = db.doc(`${PAYMENTS}/${pi.id}`)
  const apptRef = db.doc(`appointments/${apptId}`)
  await db.runTransaction(async (tx) => {
    const [l, a] = [await tx.get(ledgerRef), await tx.get(apptRef)]
    if (l.get('capturedMinor') > 0) return
    tx.update(ledgerRef, {
      status: 'paid', capturedMinor: pi.amount_received, chargeId: stripeIdOf(pi.latest_charge),
      payoutStatus: 'pending', paidAt: FieldValue.serverTimestamp(),
    })
    if (a.exists && ['authorized', undefined, null].includes(a.get('paymentStatus'))) {
      tx.update(apptRef, { amountPaid: toMajor(pi.amount_received), paymentStatus: 'paid' })
    }
  })
}

/**
 * Step 2 (from the browser after Stripe confirms, and from the webhook as a backstop if the tab
 * closed): write the booking inside the venue-day lock, then capture. Idempotent per PaymentIntent.
 */
async function finalizePayment(stripe, piId, { uid = null } = {}) {
  const ledgerRef = db.doc(`${PAYMENTS}/${piId}`)
  const ledgerSnap = await ledgerRef.get()
  if (!ledgerSnap.exists) throw new PaymentError('failed-precondition', 'Payment not found.')
  const ledger = ledgerSnap.data()
  let pi = await stripe.paymentIntents.retrieve(piId)
  if (ledger.status === 'released') throw new PaymentError('failed-precondition', 'This payment was cancelled. Please book again.')
  checkIntent(pi, ledger, { uid })

  let apptId = ledger.apptId
  if (!apptId) {
    let venue
    let items
    try {
      checkSlot(ledger.date, ledger.time)
      venue = await bookableVenue(ledger.venueId, ledger.uid)
      items = resolveTreatments(venue, ledger.treatmentIds)
      if (toMinor(items.price) !== ledger.priceMinor) throw new PaymentError('failed-precondition', 'The venue changed its prices. Nothing was charged; please book again.')
    } catch (e) {
      if (e instanceof BookingError || e instanceof PaymentError) await releasePayment(stripe, pi, ledgerRef, e.message)
      throw e
    }
    const ref = db.collection('appointments').doc()
    try {
      apptId = await db.runTransaction(async (tx) => {
        const l = (await tx.get(ledgerRef)).data()
        if (l.apptId) return l.apptId
        const busy = await lockAndReadBusy(tx, ledger.venueId, ledger.date, null, venueBlockedRanges(venue, ledger.date))
        if (clashes(busy, ledger.time, items.duration)) throw new BookingError('already-exists', `${TAKEN} Nothing was charged.`)
        tx.create(ref, {
          customerId: ledger.uid,
          userId: ledger.uid,
          barberId: ledger.venueId,
          barberName: String(venue.shopName || venue.displayName || 'Venue').slice(0, 200),
          ...items,
          date: ledger.date,
          time: ledger.time,
          notes: ledger.notes || '',
          status: 'scheduled',
          paymentMethod: ledger.method,
          amountPaid: toMajor(ledger.amountMinor),
          paymentIntentId: piId,
          paymentStatus: pi.status === 'succeeded' ? 'paid' : 'authorized',
          createdAt: new Date().toISOString(),
          source: 'primpy-web',
        })
        tx.update(ledgerRef, { apptId: ref.id, status: 'booked', bookedAt: FieldValue.serverTimestamp() })
        return ref.id
      })
    } catch (e) {
      if (e instanceof BookingError) await releasePayment(stripe, pi, ledgerRef, e.message)
      throw e
    }
  }

  if (pi.status === 'requires_capture') {
    try {
      pi = await stripe.paymentIntents.capture(piId, {}, { idempotencyKey: `primpy-capture-${piId}` })
    } catch (e) {
      pi = await stripe.paymentIntents.retrieve(piId)
      if (pi.status !== 'succeeded') {
        // The hold could not be taken (expired or cancelled): the booking must not stand unpaid.
        console.warn(`[primpy] capture failed for ${piId}`, e?.message)
        await db.doc(`appointments/${apptId}`).update({ status: 'cancelled', paymentStatus: 'failed', amountPaid: 0 })
        await ledgerRef.set({ status: 'capture_failed' }, { merge: true })
        throw new PaymentError('failed-precondition', 'We couldn’t take your payment, so the booking was cancelled. Please try again.')
      }
    }
  }
  if (pi.status === 'succeeded') await markPaid(pi, apptId)
  return apptId
}

/** { paymentIntentId } → { id } (the appointment id). */
export const primpy_completeBookingPayment = onCall(payOpts, async (req) => {
  const uid = signedInCustomer(req)
  const piId = req.data?.paymentIntentId
  try {
    if (typeof piId !== 'string' || !PI_RE.test(piId)) throw new PaymentError('invalid-argument', 'Payment reference missing.')
    return { id: await finalizePayment(stripeApi(), piId, { uid }) }
  } catch (e) {
    throw asPayHttps(e, 'complete')
  }
})

/** Refund `refundMinor` of a booking's payment (idempotent per booking) and sync the totals. */
async function refundBooking(stripe, piId, apptId, refundMinor, reason) {
  if (refundMinor > 0) {
    await stripe.refunds.create(
      { payment_intent: piId, amount: refundMinor, metadata: { app: APP_TAG, appointmentId: apptId, reason } },
      { idempotencyKey: `primpy-refund-${apptId}` },
    )
  }
  await syncRefunds(stripe, piId)
}

/** Copy the charge's refunded total from Stripe onto the ledger and the booking. */
async function syncRefunds(stripe, piId, knownRefundedMinor = null) {
  const ledgerRef = db.doc(`${PAYMENTS}/${piId}`)
  const snap = await ledgerRef.get()
  if (!snap.exists) return
  let refunded = knownRefundedMinor
  if (refunded == null) {
    const chargeId = snap.get('chargeId')
    if (!chargeId) return
    refunded = (await stripe.charges.retrieve(chargeId)).amount_refunded || 0
  }
  await db.runTransaction(async (tx) => {
    // Every read before the first write.
    const l = (await tx.get(ledgerRef)).data()
    const apptRef = l.apptId ? db.doc(`appointments/${l.apptId}`) : null
    const a = apptRef ? await tx.get(apptRef) : null
    const next = Math.max(l.refundedMinor || 0, refunded)
    tx.update(ledgerRef, { refundedMinor: next })
    if (a?.exists && (l.capturedMinor || 0) > 0) tx.update(apptRef, refundedFields(l.capturedMinor, next))
  })
}

/** Record who cancelled and what is refunded, once per booking (the first decision wins). */
async function decideCancellation(appt, apptId, actor) {
  const ledgerRef = db.doc(`${PAYMENTS}/${appt.paymentIntentId}`)
  const venue = (await db.doc(`users/${appt.barberId}`).get()).data() || {}
  return db.runTransaction(async (tx) => {
    const l = await tx.get(ledgerRef)
    if (!l.exists) return null
    if (l.get('cancellation')) return { ...l.get('cancellation'), already: true }
    const decision = refundDecision({ appt, venue, ledger: l.data(), actor })
    const cancellation = {
      actor, refundMinor: decision.refundMinor, reason: decision.reason, at: new Date().toISOString(),
      // What the charge's refunded total should reach once this refund is through.
      targetRefundedMinor: (l.get('refundedMinor') || 0) + decision.refundMinor,
    }
    tx.update(ledgerRef, { cancellation })
    return cancellation
  })
}

/**
 * Customer cancels a Primpy booking. Paid bookings follow the venue's cancellation window:
 * outside it everything is refunded; inside it the venue keeps what was paid.
 * { appointmentId } → { refunded, reason }
 */
export const primpy_cancelBooking = onCall(payOpts, async (req) => {
  const uid = signedInCustomer(req)
  const id = req.data?.appointmentId
  try {
    if (!safeId(id)) throw new BookingError('invalid-argument', 'Booking missing.')
    const ref = db.doc(`appointments/${id}`)
    const snap = await ref.get()
    const appt = snap.data()
    if (!snap.exists || appt.customerId !== uid) throw new BookingError('permission-denied', 'Booking not found.')
    if (appt.source !== 'primpy-web') throw new BookingError('failed-precondition', 'Change this booking in Snip.')
    const paid = typeof appt.paymentIntentId === 'string' && Number(appt.amountPaid) > 0
    // A paid booking already cancelled may be retried: its refund is idempotent (e.g. Stripe was down).
    const retry = appt.status === 'cancelled' && paid
    if (!retry && !['scheduled', 'confirmed', 'rescheduled'].includes(appt.status || 'scheduled')) throw new BookingError('failed-precondition', 'This booking can’t be cancelled.')
    if (!paid) {
      await ref.update({ status: 'cancelled', cancelledBy: 'customer' })
      return { refunded: 0, reason: 'nothing_paid' }
    }
    const stripe = stripeApi()
    const decision = await decideCancellation(appt, id, 'customer')
    if (!retry) await ref.update({ status: 'cancelled', cancelledBy: 'customer' })
    if (decision) await refundBooking(stripe, appt.paymentIntentId, id, decision.refundMinor, decision.reason)
    return { refunded: toMajor(decision?.refundMinor || 0), reason: decision?.reason || 'nothing_paid' }
  } catch (e) {
    throw asPayHttps(e, 'cancel')
  }
})

/**
 * Backstop for paid bookings cancelled any other way (venue dashboard, Snip, an old web client):
 * we can't tell who did it, so the customer gets everything back. primpy_cancelBooking records
 * its decision first, so this does nothing for cancellations made through it.
 */
export const primpy_paymentsOnAppointmentUpdated = paymentsOnUpdated(
  { document: 'appointments/{apptId}', region: 'europe-west2', secrets: [STRIPE_SECRET_KEY] },
  async (event) => {
    const before = event.data.before.data()
    const after = event.data.after.data()
    if (before.status === 'cancelled' || after.status !== 'cancelled') return
    if (typeof after.paymentIntentId !== 'string' || !PI_RE.test(after.paymentIntentId) || !(Number(after.amountPaid) > 0)) return
    if (!paymentsEnabled()) {
      console.warn(`[primpy] paid booking ${event.params.apptId} cancelled while payments are off; refund it by hand in Stripe (test mode)`)
      return
    }
    const decision = await decideCancellation(after, event.params.apptId, after.cancelledBy === 'customer' ? 'customer' : 'unknown')
    if (!decision || decision.already) return
    await refundBooking(stripeApi(), after.paymentIntentId, event.params.apptId, decision.refundMinor, decision.reason)
  },
)

/** Stripe → Primpy. Point a TEST-mode webhook endpoint at this function's URL. */
export const primpy_stripeWebhook = onRequest(
  { region: 'europe-west2', secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST').status(405).json({ error: 'POST only' })
      return
    }
    if (!paymentsEnabled()) {
      res.status(200).json({ received: true, ignored: 'payments off' })
      return
    }
    let stripe
    let event
    try {
      stripe = stripeApi()
      const secret = String(STRIPE_WEBHOOK_SECRET.value() || '')
      if (!secret.startsWith('whsec_')) throw new Error('webhook secret not set')
      event = stripe.webhooks.constructEvent(req.rawBody, req.get('stripe-signature'), secret)
    } catch (e) {
      res.status(400).json({ error: 'Bad signature' })
      return
    }
    if (event.livemode) {
      res.status(200).json({ received: true, ignored: 'live mode event' })
      return
    }
    const action = webhookAction(event)
    if (action.kind === 'ignore' || !action.paymentIntentId) {
      res.status(200).json({ received: true, ignored: action.reason || 'no payment intent' })
      return
    }
    const eventRef = db.doc(`${STRIPE_EVENTS}/${event.id.replace(/\//g, '_')}`)
    try {
      await eventRef.create({ type: event.type, at: FieldValue.serverTimestamp() })
    } catch (e) {
      if (e?.code === 6) { // ALREADY_EXISTS: a replay
        res.status(200).json({ received: true, duplicate: true })
        return
      }
      throw e
    }
    try {
      const ledgerRef = db.doc(`${PAYMENTS}/${action.paymentIntentId}`)
      if (action.kind === 'finalize') {
        await finalizePayment(stripe, action.paymentIntentId)
      } else if (action.kind === 'failed') {
        const l = await ledgerRef.get()
        if (l.exists && !l.get('apptId') && l.get('status') !== 'released') await ledgerRef.update({ status: 'failed', stripeStatus: action.status || null })
      } else if (action.kind === 'refunded') {
        await syncRefunds(stripe, action.paymentIntentId, action.refundedMinor)
      } else if (action.kind === 'dispute') {
        const l = await ledgerRef.get()
        if (l.exists) await ledgerRef.update({ disputed: action.open, disputeStatus: action.status || 'open' })
      }
      res.status(200).json({ received: true })
    } catch (e) {
      if (e instanceof PaymentError || e instanceof BookingError) {
        // A business outcome (slot taken, payment released, not ours): handled, don't retry.
        res.status(200).json({ received: true, outcome: e.code })
        return
      }
      await eventRef.delete().catch(() => {})
      console.error(`[primpy] stripe webhook ${event.type} failed`, e?.message)
      res.status(500).json({ error: 'Handler failed' })
    }
  },
)

/**
 * Hourly: pay each venue its share once a booking is over (or a late cancellation was kept),
 * to its Primpy Stripe Express account. Without one, the amount waits as `awaiting_account`.
 */
export const primpy_paymentsPayoutSweep = paymentsOnSchedule(
  { schedule: 'every 60 minutes', region: 'europe-west2', secrets: [STRIPE_SECRET_KEY] },
  async () => {
    if (!paymentsEnabled()) return
    const stripe = stripeApi()
    const snap = await db.collection(PAYMENTS).where('payoutStatus', 'in', ['pending', 'awaiting_account']).limit(200).get()
    const accounts = new Map()
    const accountFor = async (venueId) => {
      if (accounts.has(venueId)) return accounts.get(venueId)
      const doc = (await db.doc(`${CONNECT_ACCOUNTS}/${venueId}`).get()).data()
      let ready = null
      if (doc?.accountId) {
        const acct = await stripe.accounts.retrieve(doc.accountId)
        if (acct.capabilities?.transfers === 'active') ready = acct.id
      }
      accounts.set(venueId, ready)
      return ready
    }
    let paid = 0
    for (const s of snap.docs) {
      const ledger = s.data()
      try {
        const appt = ledger.apptId ? (await db.doc(`appointments/${ledger.apptId}`).get()).data() : null
        const d = payoutDecision({ appt, ledger })
        if (d.why === 'refund_pending' && ledger.apptId) {
          // A cancellation refund that didn't go through (same idempotency key and amount, so safe to retry).
          await refundBooking(stripe, s.id, ledger.apptId, ledger.cancellation.refundMinor, ledger.cancellation.reason)
          continue
        }
        if (!d.due) {
          if (d.why === 'nothing_kept' || d.why === 'no_booking') await s.ref.update({ payoutStatus: 'none' })
          continue
        }
        const newClient = await claimNewClient(s.ref, ledger)
        const cardFeeMinor = await cardFeeFor(stripe, s.ref, ledger)
        const amounts = payoutAmounts(d.keptMinor, { newClient, cardFeeMinor })
        const fees = { newClient, keptMinor: amounts.keptMinor, commissionMinor: amounts.commissionMinor, cardFeeMinor: amounts.cardFeeMinor }
        if (amounts.payoutMinor <= 0) {
          await s.ref.update({ payoutStatus: 'none', owedMinor: 0, fees })
          continue
        }
        const destination = await accountFor(ledger.venueId)
        if (!destination) {
          await s.ref.update({ payoutStatus: 'awaiting_account', owedMinor: amounts.payoutMinor, fees })
          continue
        }
        const t = await createHostTransfer(stripe, {
          amountMinor: amounts.payoutMinor, currency: CURRENCY, destination, bookingId: `primpy_${ledger.apptId}`,
          sourceTransaction: ledger.chargeId || null, idempotencyKey: `primpy-payout-${ledger.apptId}`,
          description: `Primpy booking ${ledger.apptId}`, metadata: { app: APP_TAG, appointmentId: ledger.apptId, venueId: ledger.venueId },
        })
        await s.ref.update({ payoutStatus: 'paid', owedMinor: 0, fees, payout: { transferId: t.transferId, amountMinor: t.amountMinor, at: new Date().toISOString() } })
        paid++
      } catch (e) {
        console.error(`[primpy] payout for ${s.id} failed`, e?.message)
      }
    }
    if (snap.size) console.log(`[primpy] payout sweep: ${snap.size} checked, ${paid} paid`)
  },
)

/**
 * The venue's Primpy payouts account (Stripe Express), for card bookings paid on Primpy.
 * Separate from its Spot Slots payee (primpy_venuePayouts), which keeps paying Spot Slots bookings.
 *   { action: 'status' }    → { connected, detailsSubmitted, payoutsEnabled, transfersActive, owed, paidOut }
 *   { action: 'setup' }     → { url }  Stripe-hosted onboarding (test mode)
 *   { action: 'dashboard' } → { url }  Stripe Express dashboard
 * Only for the caller's own venue (no admin override here).
 */
export const primpy_venueStripeConnect = onCall(payOpts, async (req) => {
  const uid = signedInCustomer(req)
  const action = typeof req.data?.action === 'string' ? req.data.action : 'status'
  try {
    if (!['status', 'setup', 'dashboard'].includes(action)) throw new PaymentError('invalid-argument', 'Unknown action.')
    const venue = (await db.doc(`users/${uid}`).get()).data()
    if (!venue || !['barber', 'admin'].includes(venue.role)) throw new PaymentError('permission-denied', 'Only venue accounts can set up payouts.')
    const stripe = stripeApi()
    const ref = db.doc(`${CONNECT_ACCOUNTS}/${uid}`)
    let accountId = (await ref.get()).get('accountId') || null

    if (action === 'setup') {
      if (!accountId) {
        let email
        try { email = (await getAuth().getUser(uid)).email || undefined } catch { /* none */ }
        // The platform helper takes no idempotency key; add one so a double click makes one account.
        accountId = await createExpressAccount(
          { accounts: { create: (p) => stripe.accounts.create(p, { idempotencyKey: `primpy-connect-${uid}` }) } },
          { email, brand: APP_TAG, userId: uid },
        )
        await ref.set({ accountId, createdAt: FieldValue.serverTimestamp() }, { merge: true })
      }
      const back = `${SITE_URL}/business/payouts`
      return { url: await createOnboardingLink(stripe, { accountId, returnUrl: `${back}?primpyStripe=done`, refreshUrl: `${back}?primpyStripe=expired` }) }
    }
    if (action === 'dashboard') {
      if (!accountId) throw new PaymentError('failed-precondition', 'Set up payouts first.')
      return { url: (await stripe.accounts.createLoginLink(accountId)).url }
    }
    const ledgers = await db.collection(PAYMENTS).where('venueId', '==', uid).get()
    let owed = 0
    let paidOut = 0
    for (const l of ledgers.docs) {
      const x = l.data()
      if (x.payoutStatus === 'awaiting_account' || x.payoutStatus === 'pending') owed += x.owedMinor || 0
      if (x.payoutStatus === 'paid') paidOut += x.payout?.amountMinor || 0
    }
    let view = { connected: false, detailsSubmitted: false, payoutsEnabled: false, transfersActive: false }
    if (accountId) {
      const a = await stripe.accounts.retrieve(accountId)
      view = { connected: true, detailsSubmitted: !!a.details_submitted, payoutsEnabled: !!a.payouts_enabled, transfersActive: a.capabilities?.transfers === 'active' }
      await ref.set({ ...view, checkedAt: FieldValue.serverTimestamp() }, { merge: true })
    }
    return { ...view, owed: toMajor(owed), paidOut: toMajor(paidOut) }
  } catch (e) {
    throw asPayHttps(e, `connect ${action}`)
  }
})

/**
 * The customer's saved cards (Stripe customer + SetupIntent).
 *   { action: 'list' }                       → { cards: [{ id, brand, last4, exp }] }
 *   { action: 'setup' }                      → { clientSecret }  confirm with Stripe.js to add a card
 *   { action: 'remove', paymentMethodId }    → { removed: true }
 */
export const primpy_savedCards = onCall(payOpts, async (req) => {
  const uid = signedInCustomer(req)
  const action = typeof req.data?.action === 'string' ? req.data.action : 'list'
  try {
    const stripe = stripeApi()
    if (action === 'list') {
      const customer = await stripeCustomer(stripe, uid, { create: false })
      if (!customer) return { cards: [] }
      const list = await stripe.paymentMethods.list({ customer, type: 'card', limit: 20 })
      return { cards: list.data.map(cardView) }
    }
    if (action === 'setup') {
      const customer = await stripeCustomer(stripe, uid)
      const si = await stripe.setupIntents.create({
        customer, usage: 'on_session', automatic_payment_methods: { enabled: true, allow_redirects: 'never' }, metadata: { app: APP_TAG, uid },
      })
      return { clientSecret: si.client_secret }
    }
    if (action === 'remove') {
      const pmId = req.data?.paymentMethodId
      if (typeof pmId !== 'string' || !PM_RE.test(pmId)) throw new PaymentError('invalid-argument', 'Card not found.')
      const customer = await stripeCustomer(stripe, uid, { create: false })
      const pm = await stripe.paymentMethods.retrieve(pmId)
      if (!customer || stripeIdOf(pm.customer) !== customer) throw new PaymentError('permission-denied', 'Card not found.')
      await stripe.paymentMethods.detach(pmId)
      return { removed: true }
    }
    throw new PaymentError('invalid-argument', 'Unknown action.')
  } catch (e) {
    throw asPayHttps(e, `cards ${action}`)
  }
})
/* ---------- end PAYMENTS ---------- */
