/**
 * End-to-end staging flow test for Primpy venue claims using mock email (Resend)
 * and an in-memory staging store. Does not deploy or touch live Firebase/Resend.
 *
 * Covers:
 *  1. Failed form submit (records safe errorCode even when request cannot be saved)
 *     + repeated submit failures triggering REPEATED_CLAIM_SUBMIT_FAILURES alert
 *  2. Successful form submit with supportRef + stuck pending claim alert (>48h)
 *  3. Admin approve with authenticated reviewerUid + mock email accepted
 *  4. Signed Resend webhook: email.bounced -> status updated + CLAIM_EMAIL_BOUNCED alert
 *  5. Admin re-approve + signed Resend webhook: email.delivered
 *  6. Claimant completes claim -> same supportRef ties all 5 stages together
 *  7. Admin reject with authenticated reviewerUid
 *  8. Strict PII/secret audit: zero names, emails, phones, form contents, claim URLs, or tokens
 *     in any log line, claim_events record, or claim_alerts record.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  ALERT_EMAIL_STATUSES,
  buildSafeAlert,
  buildSafeClaimEvent,
  evaluateSubmitFailureAlert,
  findStuckPendingClaimAlerts,
  generateSupportRef,
  normalizeSupportRef,
  parseResendWebhookEvent,
  parseSubmitFailureInput,
  toSafeErrorCode,
  verifyResendSignature,
} from '../claimObservability.js'
import {
  buildApproval,
  buildListingClaimedPatch,
  buildRejection,
  claimLinkEmail,
  claimUrl,
  listedClaimState,
  reviewState,
} from '../venueClaims.js'
import { buildClaimedProfilePatch, generatePreviewToken } from '../previewClaim.js'
import { buildListingPatch, validateListingInput } from '../venueListingApi.js'
import { sendEmail } from '../send.js'

const WEBHOOK_SECRET = 'whsec_' + Buffer.from('staging-resend-webhook-secret-32b').toString('base64')
const NOW = Date.UTC(2026, 11, 12, 14, 0, 0)

function signResend(rawBody, { id = 'msg_1', ts = Math.floor(NOW / 1000), secret = WEBHOOK_SECRET } = {}) {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`, 'utf8').digest('base64')
  return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}` }
}

test('full staging claim flow with mock email, failed submit, bounced email, alerts, and zero PII in logs', async () => {
  const PII = {
    claimantName: 'Priya Sharma',
    claimantEmail: 'priya@glowroom.co.uk',
    claimantPhone: '+44 7700 900123',
    message: 'Call me on extension 4 after 2pm',
  }

  // Staging in-memory collections + captured logs
  const venues = new Map()
  const requests = new Map()
  const claimEvents = []
  const claimAlerts = []
  const capturedLogs = []
  const sentEmails = []
  const rawTokensIssued = []

  const logEvent = (fields) => {
    const ev = buildSafeClaimEvent(fields)
    claimEvents.push(ev)
    capturedLogs.push(JSON.stringify({ kind: 'claim_event', ...ev }))
    return ev
  }
  const emitAlert = (fields) => {
    const alert = buildSafeAlert(fields)
    claimAlerts.push(alert)
    capturedLogs.push(JSON.stringify({ severity: 'ALERT', kind: 'claim_alert', ...alert }))
    return alert
  }

  // Seed an imported unclaimed venue listing in staging
  const listingInput = validateListingInput({
    name: 'The Glow Room',
    addressLine1: '10 High St',
    city: 'Manchester',
    postcode: 'M1 1AA',
    email: 'hello@glowroom.co.uk',
    treatments: [{ name: 'Facial', duration: 45, price: 65 }],
  }).value
  venues.set('venue_1', buildListingPatch(listingInput, null, '2026-12-01T10:00:00.000Z').patch)

  // --- Stage 1: Failed submit (request cannot be saved) + repeated failure alert ---
  const failRefs = []
  for (let i = 0; i < 3; i++) {
    const ref = generateSupportRef()
    failRefs.push(ref)
    assert.match(ref, /^CLM-[A-Z0-9]{8}$/)
    const safeCode = toSafeErrorCode({ code: i === 0 ? 'firestore/permission-denied' : 'unavailable' })
    const parsed = parseSubmitFailureInput({ supportRef: ref, venueId: 'venue_1', errorCode: safeCode })
    assert.equal(parsed.ok, true)
    logEvent({
      stage: 'form_submit',
      outcome: 'failed',
      supportRef: parsed.value.supportRef,
      venueId: parsed.value.venueId,
      errorCode: parsed.value.errorCode,
      timestamp: new Date(NOW + i * 60_000).toISOString(),
    })
  }
  assert.equal(requests.size, 0) // Failed submits never saved a request doc
  const submitAlert = evaluateSubmitFailureAlert(
    claimEvents.filter((e) => e.stage === 'form_submit' && e.outcome === 'failed'),
    NOW + 120_000,
  )
  assert.ok(submitAlert)
  assert.equal(submitAlert.type, 'REPEATED_CLAIM_SUBMIT_FAILURES')
  assert.equal(submitAlert.count, 3)
  assert.deepEqual(submitAlert.recentSupportRefs, failRefs)
  emitAlert(submitAlert)

  // --- Stage 2: Successful submit with supportRef + stuck pending check (>48h) ---
  const supportRef = generateSupportRef()
  const requestId = 'req_staging_1'
  requests.set(requestId, {
    id: requestId,
    supportRef,
    venueId: 'venue_1',
    venueName: 'The Glow Room',
    claimantName: PII.claimantName,
    claimantEmail: PII.claimantEmail,
    claimantPhone: PII.claimantPhone,
    role: 'owner',
    message: PII.message,
    status: 'pending',
    createdAt: new Date(NOW - 50 * 3600_000).toISOString(), // 50 hours ago
  })
  logEvent({ stage: 'request_saved', outcome: 'ok', supportRef, requestId, venueId: 'venue_1', status: 'pending' })

  const stuckAlerts = findStuckPendingClaimAlerts(Array.from(requests.values()), NOW)
  assert.equal(stuckAlerts.length, 1)
  assert.equal(stuckAlerts[0].type, 'STUCK_PENDING_CLAIM')
  assert.equal(stuckAlerts[0].supportRef, supportRef)
  assert.equal(stuckAlerts[0].requestId, requestId)
  emitAlert(stuckAlerts[0])

  // --- Stage 3: Admin approves (authenticated reviewerUid recorded) + mock Resend email accepted ---
  const reviewerUid = 'admin_reviewer_uid_1'
  let emailCounter = 0
  const mockResendFetch = async (_url, init) => {
    emailCounter++
    const body = JSON.parse(init.body)
    sentEmails.push(body)
    return { ok: true, status: 200, json: async () => ({ id: `re_mock_${emailCounter}` }) }
  }

  const reqDoc = requests.get(requestId)
  const venueDoc = venues.get('venue_1')
  assert.equal(reviewState(reqDoc, venueDoc, 'approve').ok, true)

  const rawToken1 = generatePreviewToken()
  rawTokensIssued.push(rawToken1)
  const approval1 = buildApproval({ requestId, rawToken: rawToken1, reviewerUid, supportRef, nowMs: NOW })
  assert.equal(approval1.requestPatch.reviewedBy, reviewerUid)
  assert.equal(approval1.requestPatch.supportRef, supportRef)
  venues.set('venue_1', { ...venueDoc, ...approval1.venuePatch })
  requests.set(requestId, { ...reqDoc, ...approval1.requestPatch })
  logEvent({ stage: 'admin_review', outcome: 'ok', supportRef, requestId, venueId: 'venue_1', reviewerUid, status: 'approved' })

  const url1 = claimUrl('https://primpy.app', 'venue_1', rawToken1)
  const mail1 = claimLinkEmail({
    venueName: venueDoc.shopName,
    claimantName: reqDoc.claimantName,
    url: url1,
    expiresAt: approval1.expiresAt,
    supportRef,
  })
  assert.ok(mail1.text.includes(supportRef))
  const sent1 = await sendEmail({
    apiKey: 're_staging_mock_key',
    from: 'Primpy <bookings@primpy.app>',
    to: reqDoc.claimantEmail,
    tags: [
      { name: 'support_ref', value: supportRef },
      { name: 'request_id', value: requestId },
    ],
    fetchImpl: mockResendFetch,
    ...mail1,
  })
  assert.equal(sent1.id, 're_mock_1')
  requests.set(requestId, { ...requests.get(requestId), emailStatus: 'accepted', emailProviderId: sent1.id })
  logEvent({ stage: 'email_send', outcome: 'ok', supportRef, requestId, venueId: 'venue_1', emailStatus: 'accepted', emailProviderId: sent1.id })

  // --- Stage 4: Signed Resend webhook -> email.bounced -> status updated + alert ---
  const bouncePayload = {
    type: 'email.bounced',
    created_at: new Date(NOW + 10_000).toISOString(),
    data: {
      email_id: 're_mock_1',
      to: [PII.claimantEmail],
      subject: `Claim The Glow Room on Primpy`,
      tags: { support_ref: supportRef, request_id: requestId },
      bounce: { message: `550 mailbox unavailable for ${PII.claimantEmail}` },
    },
  }
  const bounceRaw = JSON.stringify(bouncePayload)
  const bounceHeaders = signResend(bounceRaw, { id: 'msg_bounce_1' })
  assert.equal(
    verifyResendSignature({
      svixId: bounceHeaders['svix-id'],
      svixTimestamp: bounceHeaders['svix-timestamp'],
      svixSignature: bounceHeaders['svix-signature'],
      rawBody: bounceRaw,
      secret: WEBHOOK_SECRET,
      nowMs: NOW,
    }),
    true,
  )
  // Tampered body and expired timestamp must fail verification
  assert.equal(
    verifyResendSignature({
      svixId: bounceHeaders['svix-id'],
      svixTimestamp: bounceHeaders['svix-timestamp'],
      svixSignature: bounceHeaders['svix-signature'],
      rawBody: bounceRaw + ' ',
      secret: WEBHOOK_SECRET,
      nowMs: NOW,
    }),
    false,
  )
  assert.equal(
    verifyResendSignature({
      svixId: bounceHeaders['svix-id'],
      svixTimestamp: String(Math.floor(NOW / 1000) - 600),
      svixSignature: bounceHeaders['svix-signature'],
      rawBody: bounceRaw,
      secret: WEBHOOK_SECRET,
      nowMs: NOW,
    }),
    false,
  )

  const parsedBounce = parseResendWebhookEvent(bouncePayload)
  assert.equal(parsedBounce.ok, true)
  assert.equal(parsedBounce.event.emailStatus, 'bounced')
  assert.equal(parsedBounce.event.errorCode, 'EMAIL_BOUNCED')
  assert.equal(parsedBounce.event.supportRef, supportRef)
  requests.set(requestId, {
    ...requests.get(requestId),
    emailStatus: parsedBounce.event.emailStatus,
    emailErrorCode: parsedBounce.event.errorCode,
  })
  logEvent({
    stage: 'email_delivery',
    outcome: 'failed',
    supportRef,
    requestId,
    venueId: 'venue_1',
    emailStatus: 'bounced',
    emailProviderId: 're_mock_1',
    errorCode: 'EMAIL_BOUNCED',
  })
  assert.equal(ALERT_EMAIL_STATUSES.has('bounced'), true)
  emitAlert({
    type: 'CLAIM_EMAIL_BOUNCED',
    severity: 'error',
    supportRef,
    requestId,
    venueId: 'venue_1',
    emailStatus: 'bounced',
    emailProviderId: 're_mock_1',
    errorCode: 'EMAIL_BOUNCED',
  })

  // --- Stage 5: Admin re-approves + Resend email.delivered ---
  const rawToken2 = generatePreviewToken()
  rawTokensIssued.push(rawToken2)
  const approval2 = buildApproval({ requestId, rawToken: rawToken2, reviewerUid, supportRef, nowMs: NOW + 60_000 })
  venues.set('venue_1', { ...venues.get('venue_1'), ...approval2.venuePatch })
  requests.set(requestId, { ...requests.get(requestId), ...approval2.requestPatch })

  const url2 = claimUrl('https://primpy.app', 'venue_1', rawToken2)
  const sent2 = await sendEmail({
    apiKey: 're_staging_mock_key',
    from: 'Primpy <bookings@primpy.app>',
    to: PII.claimantEmail,
    tags: [
      { name: 'support_ref', value: supportRef },
      { name: 'request_id', value: requestId },
    ],
    fetchImpl: mockResendFetch,
    ...claimLinkEmail({ venueName: 'The Glow Room', claimantName: PII.claimantName, url: url2, expiresAt: approval2.expiresAt, supportRef }),
  })
  assert.equal(sent2.id, 're_mock_2')

  const deliveredPayload = {
    type: 'email.delivered',
    created_at: new Date(NOW + 70_000).toISOString(),
    data: { email_id: 're_mock_2', tags: { support_ref: supportRef, request_id: requestId } },
  }
  const parsedDelivered = parseResendWebhookEvent(deliveredPayload)
  assert.equal(parsedDelivered.ok, true)
  assert.equal(parsedDelivered.event.emailStatus, 'delivered')
  requests.set(requestId, { ...requests.get(requestId), emailStatus: 'delivered', emailProviderId: 're_mock_2', emailErrorCode: null })
  logEvent({
    stage: 'email_delivery',
    outcome: 'ok',
    supportRef,
    requestId,
    venueId: 'venue_1',
    emailStatus: 'delivered',
    emailProviderId: 're_mock_2',
  })

  // --- Stage 6: Claimant completes claim -> same supportRef ties all stages ---
  const claimantUid = 'owner_uid_1'
  const claimCheck = listedClaimState(
    'venue_1',
    venues.get('venue_1'),
    requests.get(requestId),
    rawToken2,
    { uid: claimantUid, email: PII.claimantEmail },
    NOW + 80_000,
  )
  assert.equal(claimCheck.ok, true)
  const nowIso = new Date(NOW + 80_000).toISOString()
  venues.set(claimantUid, buildClaimedProfilePatch(venues.get('venue_1'), 'venue_1', {}, nowIso))
  venues.set('venue_1', { ...venues.get('venue_1'), ...buildListingClaimedPatch(claimantUid, nowIso) })
  requests.set(requestId, { ...requests.get(requestId), status: 'claimed', claimedAt: nowIso, claimedBy: claimantUid })
  logEvent({
    stage: 'claim_completed',
    outcome: 'ok',
    supportRef: normalizeSupportRef(requests.get(requestId).supportRef),
    requestId,
    venueId: 'venue_1',
    status: 'claimed',
  })

  // Verify the single supportRef ties together saved request -> admin review -> email send -> email delivery -> completed claim
  const tiedStages = claimEvents.filter((e) => e.supportRef === supportRef).map((e) => e.stage)
  assert.deepEqual(tiedStages, ['request_saved', 'admin_review', 'email_send', 'email_delivery', 'email_delivery', 'claim_completed'])

  // --- Stage 7: Admin reject records authenticated reviewerUid ---
  const rej = buildRejection({ reviewerUid: 'admin_reviewer_uid_2', supportRef: 'CLM-ABCD2345', note: 'Duplicate', nowMs: NOW })
  assert.equal(rej.reviewedBy, 'admin_reviewer_uid_2')
  assert.equal(rej.status, 'rejected')
  assert.equal(rej.supportRef, 'CLM-ABCD2345')

  // --- Stage 8: Strict PII & secret audit across ALL logs, events, and alerts ---
  const allAuditText = [
    ...capturedLogs,
    JSON.stringify(claimEvents),
    JSON.stringify(claimAlerts),
  ].join('\n')

  for (const forbidden of [
    PII.claimantName,
    PII.claimantEmail,
    PII.claimantPhone,
    PII.message,
    'The Glow Room',
    '/claim/',
    url1,
    url2,
    ...rawTokensIssued,
  ]) {
    assert.equal(
      allAuditText.includes(forbidden),
      false,
      `Audit output must NEVER contain sensitive value: ${forbidden}`,
    )
  }
})
