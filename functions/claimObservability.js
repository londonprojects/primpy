/**
 * Privacy-safe observability, support references, email delivery tracking,
 * and alerting helpers for the Primpy venue claim flow.
 *
 * SECURITY / PRIVACY INVARIANT:
 * Nothing in this module ever logs or stores claimant names, email addresses,
 * phone numbers, form messages, review notes, claim URLs, or raw claim tokens.
 * Only opaque IDs, support references, statuses, and allowlisted error codes
 * are emitted.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const CLAIM_EVENTS_COLLECTION = 'claim_events'
export const CLAIM_ALERTS_COLLECTION = 'claim_alerts'

export const SUPPORT_REF_RE = /^CLM-[A-Z0-9]{6,12}$/
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O/1/I

export const SUBMIT_FAILURE_ALERT_THRESHOLD = 3
export const SUBMIT_FAILURE_WINDOW_MS = 15 * 60_000 // 15 minutes
export const STUCK_PENDING_MAX_AGE_MS = 48 * 3600_000 // 48 hours
const WEBHOOK_MAX_SKEW_SEC = 300 // 5 minutes

export const SAFE_ERROR_CODES = new Set([
  'PERMISSION_DENIED',
  'UNAVAILABLE',
  'DEADLINE_EXCEEDED',
  'UNAUTHENTICATED',
  'INVALID_ARGUMENT',
  'FAILED_PRECONDITION',
  'RESOURCE_EXHAUSTED',
  'NETWORK_ERROR',
  'EMAIL_SEND_FAILED',
  'EMAIL_BOUNCED',
  'EMAIL_COMPLAINED',
  'EMAIL_DELAYED',
  'UNKNOWN_ERROR',
])

const RESEND_EVENT_TO_STATUS = {
  'email.sent': 'accepted',
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delivery_delayed',
  'email.failed': 'failed',
}

export const ALERT_EMAIL_STATUSES = new Set(['bounced', 'complained', 'failed'])

/** Generate a human-readable support reference like `CLM-7K9P2M4X`. */
export function generateSupportRef() {
  const bytes = randomBytes(8)
  let out = 'CLM-'
  for (let i = 0; i < 8; i++) {
    out += REF_ALPHABET[bytes[i] % REF_ALPHABET.length]
  }
  return out
}

/** Return a validated uppercase support reference or null. */
export function normalizeSupportRef(v) {
  if (typeof v !== 'string') return null
  const s = v.trim().toUpperCase()
  return SUPPORT_REF_RE.test(s) ? s : null
}

/** Map any client/server error or code string to an allowlisted safe error code. */
export function toSafeErrorCode(errOrCode) {
  const raw =
    typeof errOrCode === 'string'
      ? errOrCode
      : typeof errOrCode?.code === 'string'
        ? errOrCode.code
        : typeof errOrCode?.name === 'string'
          ? errOrCode.name
          : ''
  const norm = raw.trim().toLowerCase().replace(/^firestore\//, '').replace(/^functions\//, '').replace(/^auth\//, '')
  const direct = norm.toUpperCase().replace(/-/g, '_')
  if (SAFE_ERROR_CODES.has(direct)) return direct
  if (norm.includes('permission')) return 'PERMISSION_DENIED'
  if (norm.includes('unauthenticated')) return 'UNAUTHENTICATED'
  if (norm.includes('unavailable') || norm.includes('offline')) return 'UNAVAILABLE'
  if (norm.includes('deadline') || norm.includes('timeout')) return 'DEADLINE_EXCEEDED'
  if (norm.includes('invalid')) return 'INVALID_ARGUMENT'
  if (norm.includes('precondition')) return 'FAILED_PRECONDITION'
  if (norm.includes('exhausted') || norm.includes('quota') || norm.includes('429')) return 'RESOURCE_EXHAUSTED'
  if (norm.includes('network') || norm.includes('fetch') || norm.includes('typeerror')) return 'NETWORK_ERROR'
  return 'UNKNOWN_ERROR'
}

const cleanId = (v, max = 128) => {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s || s.length > max || /[\s@:/]/.test(s)) return null
  return s
}

/**
 * Build a strictly allowlisted, PII-free claim telemetry event.
 * Never accepts names, emails, phones, form messages, URLs, or tokens.
 */
export function buildSafeClaimEvent({
  stage,
  outcome,
  supportRef,
  requestId = null,
  venueId = null,
  reviewerUid = null,
  status = null,
  emailStatus = null,
  emailProviderId = null,
  errorCode = null,
  timestamp = new Date().toISOString(),
}) {
  const ev = {
    stage: String(stage || 'unknown'),
    outcome: String(outcome || 'unknown'),
    supportRef: normalizeSupportRef(supportRef) || null,
    timestamp,
  }
  const reqId = cleanId(requestId)
  const vId = cleanId(venueId)
  const revId = cleanId(reviewerUid)
  const provId = cleanId(emailProviderId)
  if (reqId) ev.requestId = reqId
  if (vId) ev.venueId = vId
  if (revId) ev.reviewerUid = revId
  if (typeof status === 'string' && status) ev.status = status
  if (typeof emailStatus === 'string' && emailStatus) ev.emailStatus = emailStatus
  if (provId) ev.emailProviderId = provId
  if (errorCode) ev.errorCode = toSafeErrorCode(errorCode)
  return ev
}

/**
 * Build a strictly allowlisted, PII-free alert payload.
 */
export function buildSafeAlert({
  type,
  severity = 'warning',
  supportRef = null,
  requestId = null,
  venueId = null,
  emailProviderId = null,
  emailStatus = null,
  errorCode = null,
  count = null,
  windowMinutes = null,
  ageHours = null,
  recentErrorCodes = null,
  recentSupportRefs = null,
  timestamp = new Date().toISOString(),
}) {
  const alert = {
    type: String(type),
    severity: String(severity),
    timestamp,
  }
  const ref = normalizeSupportRef(supportRef)
  if (ref) alert.supportRef = ref
  const reqId = cleanId(requestId)
  if (reqId) alert.requestId = reqId
  const vId = cleanId(venueId)
  if (vId) alert.venueId = vId
  const provId = cleanId(emailProviderId)
  if (provId) alert.emailProviderId = provId
  if (typeof emailStatus === 'string' && emailStatus) alert.emailStatus = emailStatus
  if (errorCode) alert.errorCode = toSafeErrorCode(errorCode)
  if (typeof count === 'number' && Number.isFinite(count)) alert.count = count
  if (typeof windowMinutes === 'number' && Number.isFinite(windowMinutes)) alert.windowMinutes = windowMinutes
  if (typeof ageHours === 'number' && Number.isFinite(ageHours)) alert.ageHours = Math.round(ageHours * 10) / 10
  if (Array.isArray(recentErrorCodes) && recentErrorCodes.length) {
    alert.recentErrorCodes = Array.from(new Set(recentErrorCodes.map(toSafeErrorCode))).slice(0, 10)
  }
  if (Array.isArray(recentSupportRefs) && recentSupportRefs.length) {
    alert.recentSupportRefs = Array.from(new Set(recentSupportRefs.map(normalizeSupportRef).filter(Boolean))).slice(0, 10)
  }
  return alert
}

/**
 * Validate a client-reported submit failure payload (safe fields only).
 */
export function parseSubmitFailureInput(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const supportRef = normalizeSupportRef(d.supportRef) || generateSupportRef()
  const venueId = cleanId(d.venueId)
  if (!venueId) return { ok: false, message: 'Missing or invalid venueId.' }
  const errorCode = toSafeErrorCode(d.errorCode)
  return { ok: true, value: { supportRef, venueId, errorCode } }
}

/**
 * Verify Resend / Svix webhook signature (`svix-id`, `svix-timestamp`, `svix-signature`).
 * Signed payload is `${svixId}.${svixTimestamp}.${rawBody}`, HMAC-SHA256 base64.
 */
export function verifyResendSignature({ svixId, svixTimestamp, svixSignature, rawBody, secret, nowMs = Date.now() }) {
  if (
    typeof svixId !== 'string' ||
    typeof svixTimestamp !== 'string' ||
    typeof svixSignature !== 'string' ||
    typeof secret !== 'string'
  ) {
    return false
  }
  const id = svixId.trim()
  const tsStr = svixTimestamp.trim()
  const cleanSecret = secret.trim()
  if (!id || !tsStr || !cleanSecret || cleanSecret === 'none') return false
  if (rawBody === undefined || rawBody === null) return false

  const ts = Number(tsStr)
  if (!Number.isFinite(ts)) return false
  const nowSec = Math.floor(nowMs / 1000)
  if (Math.abs(nowSec - ts) > WEBHOOK_MAX_SKEW_SEC) return false

  const keyBytes = cleanSecret.startsWith('whsec_')
    ? Buffer.from(cleanSecret.slice('whsec_'.length), 'base64')
    : Buffer.from(cleanSecret, 'utf8')
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)
  const expected = createHmac('sha256', keyBytes).update(`${id}.${tsStr}.${bodyStr}`, 'utf8').digest('base64')
  const expectedBuf = Buffer.from(expected, 'utf8')

  const candidates = svixSignature
    .trim()
    .split(/\s+/)
    .map((part) => part.split(','))
    .filter((kv) => kv.length === 2 && kv[0] === 'v1' && kv[1])
    .map(([, sig]) => sig)

  for (const cand of candidates) {
    const candBuf = Buffer.from(cand, 'utf8')
    if (candBuf.length === expectedBuf.length && timingSafeEqual(candBuf, expectedBuf)) {
      return true
    }
  }
  return false
}

/**
 * Parse a Resend webhook payload into strictly PII-free delivery metadata.
 * Discards recipient emails, subjects, HTML, and raw bounce strings.
 */
export function parseResendWebhookEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Webhook payload must be a JSON object.' }
  }
  const type = typeof raw.type === 'string' ? raw.type.trim() : ''
  const emailStatus = RESEND_EVENT_TO_STATUS[type]
  if (!emailStatus) {
    return { ok: true, ignored: true, type }
  }

  const data = raw.data && typeof raw.data === 'object' ? raw.data : {}
  const emailProviderId = cleanId(data.email_id || data.id)
  if (!emailProviderId) {
    return { ok: false, error: 'Missing data.email_id.' }
  }

  // Resend tags can arrive as an object `{ support_ref: "CLM-..." }` or array `[{ name, value }]`.
  const tags = {}
  if (Array.isArray(data.tags)) {
    for (const t of data.tags) {
      if (t && typeof t.name === 'string' && typeof t.value === 'string') {
        tags[t.name] = t.value
      }
    }
  } else if (data.tags && typeof data.tags === 'object') {
    for (const [k, v] of Object.entries(data.tags)) {
      if (typeof v === 'string') tags[k] = v
    }
  }

  const errorCode =
    emailStatus === 'bounced'
      ? 'EMAIL_BOUNCED'
      : emailStatus === 'complained'
        ? 'EMAIL_COMPLAINED'
        : emailStatus === 'failed'
          ? 'EMAIL_SEND_FAILED'
          : emailStatus === 'delivery_delayed'
            ? 'EMAIL_DELAYED'
            : null

  return {
    ok: true,
    ignored: false,
    event: {
      type,
      emailStatus,
      emailProviderId,
      requestId: cleanId(tags.request_id),
      supportRef: normalizeSupportRef(tags.support_ref),
      errorCode,
      createdAt: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    },
  }
}

/**
 * Return true when submit failures within the rolling window hit or exceed threshold.
 */
export function evaluateSubmitFailureAlert(
  recentEvents,
  nowMs = Date.now(),
  { threshold = SUBMIT_FAILURE_ALERT_THRESHOLD, windowMs = SUBMIT_FAILURE_WINDOW_MS } = {},
) {
  const cutoff = nowMs - windowMs
  const inWindow = (Array.isArray(recentEvents) ? recentEvents : []).filter((e) => {
    const t = typeof e?.timestampMs === 'number' ? e.timestampMs : Date.parse(e?.timestamp || '')
    return Number.isFinite(t) && t >= cutoff && t <= nowMs + 60_000
  })
  if (inWindow.length < threshold) return null
  return buildSafeAlert({
    type: 'REPEATED_CLAIM_SUBMIT_FAILURES',
    severity: 'error',
    count: inWindow.length,
    windowMinutes: Math.round(windowMs / 60_000),
    recentErrorCodes: inWindow.map((e) => e.errorCode).filter(Boolean),
    recentSupportRefs: inWindow.map((e) => e.supportRef).filter(Boolean),
    timestamp: new Date(nowMs).toISOString(),
  })
}

/**
 * Return safe alerts for pending claim requests older than maxAgeMs (default 48h).
 */
export function findStuckPendingClaimAlerts(
  requests,
  nowMs = Date.now(),
  { maxAgeMs = STUCK_PENDING_MAX_AGE_MS } = {},
) {
  const alerts = []
  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r || r.status !== 'pending') continue
    const createdMs =
      typeof r.createdAtMs === 'number'
        ? r.createdAtMs
        : typeof r.createdAt?.toMillis === 'function'
          ? r.createdAt.toMillis()
          : Date.parse(r.createdAt || '')
    if (!Number.isFinite(createdMs)) continue
    const ageMs = nowMs - createdMs
    if (ageMs < maxAgeMs) continue
    alerts.push(
      buildSafeAlert({
        type: 'STUCK_PENDING_CLAIM',
        severity: 'warning',
        requestId: r.id,
        venueId: r.venueId,
        supportRef: r.supportRef,
        ageHours: ageMs / 3600_000,
        timestamp: new Date(nowMs).toISOString(),
      }),
    )
  }
  return alerts
}
