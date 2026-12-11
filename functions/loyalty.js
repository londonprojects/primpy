/**
 * Primpy Rewards (points) + Refer a friend (credit) — agent LOYALTY.
 *
 * Firestore (all written ONLY by Cloud Functions with the Admin SDK; see firestore.rules):
 *   loyalty_ledger/{id}            { userId, type: earn|reverse|referral|redeem, points?, creditPence?,
 *                                    appointmentId?, referredUserId?, reason?, createdAt }
 *                                  id = `${appointmentId}_earn` / `${appointmentId}_reverse` /
 *                                  `referral_${referredUid}_referrer|referred`, so retries never double-count.
 *   loyalty_accounts/{uid}         { points, lifetimePoints, creditPence, referralCode, referredBy,
 *                                    referralCount, referralRewardedCount, recent[], updatedAt }
 *                                  (owner-readable summary; `recent` is the last few ledger entries so
 *                                  the wallet needs no composite index)
 *   loyalty_referral_codes/{CODE}  { uid, createdAt }                      server only
 *   loyalty_referrals/{referredUid}{ referrerId, referredId, code, status: pending|rewarded|blocked,
 *                                    createdAt, rewardedAt?, referrerCapped? }   server only
 *
 * Why a separate `loyalty_accounts` doc and not `users/{uid}.loyalty`: every signed-in user may read
 * every `users` doc (Snip needs it), and Snip's own clients write `users` docs with full sets, so a
 * server-only field there would both leak and break Snip writes behind a new rule guard.
 *
 * Redemption (points/credit -> money off) waits for Spot Slots voucher support: see redeemReward().
 */
import { LOYALTY } from './loyaltyConfig.js'
import { londonNow } from './booking.js'

export { LOYALTY }

export const COL = {
  ledger: 'loyalty_ledger',
  accounts: 'loyalty_accounts',
  codes: 'loyalty_referral_codes',
  referrals: 'loyalty_referrals',
}

const RECENT_MAX = 12
const TIME_RE = /^\d{2}:\d{2}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export class LoyaltyError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/* ---------------------------------------------------------------- appointments -> points */

const str = (v) => (typeof v === 'string' ? v : '')
const num = (v) => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Who booked: `customerId` (enforced by the rules) or the older `userId`. */
export function customerOf(appt) {
  const id = str(appt?.customerId) || str(appt?.userId)
  return id && !id.includes('/') ? id : null
}

/** Only Primpy bookings earn (Snip-app bookings share the collection but are not part of the scheme). */
export const isEligible = (appt, cfg = LOYALTY) => !!appt && cfg.eligibleSources.includes(str(appt.source))

const VOID = new Set(['cancelled', 'canceled', 'no-show', 'noshow'])

/** True once the booking's start + duration is in the past, in London time. */
export function hasEnded(appt, now = new Date(), cfg = LOYALTY) {
  const date = str(appt?.date)
  const time = str(appt?.time)
  if (!DATE_RE.test(date)) return false
  const { date: today, minutes } = londonNow(now)
  if (date < today) return true
  if (date > today) return false
  if (!TIME_RE.test(time)) return false
  const [h, m] = time.split(':').map(Number)
  const dur = num(appt.duration) || cfg.defaultDurationMinutes
  return h * 60 + m + dur <= minutes
}

/**
 * 'completed' — status completed, or still scheduled/confirmed with its time passed;
 * 'void'      — cancelled or no-show;
 * 'pending'   — anything else (upcoming, or a Snip `rescheduled` placeholder).
 */
export function appointmentOutcome(appt, now = new Date(), cfg = LOYALTY) {
  const status = str(appt?.status).toLowerCase() || 'scheduled'
  if (VOID.has(status)) return 'void'
  if (status === 'completed') return 'completed'
  if (['scheduled', 'confirmed', 'updated'].includes(status)) return hasEnded(appt, now, cfg) ? 'completed' : 'pending'
  return 'pending'
}

/**
 * Points for a booking. Card-prepaid money (deposit | full, on `amountPaid`) earns
 * pointsPerPoundPrepaid; money paid at the venue (pay-at-venue bookings, and the rest of a
 * deposit booking) earns pointsPerPoundVenue. Amounts are £ in the doc; maths is in pence.
 */
export function pointsForAppointment(appt, cfg = LOYALTY) {
  const pricePence = Math.round(num(appt?.price) * 100)
  const method = str(appt?.paymentMethod) || 'venue'
  const prepaid = method === 'deposit' || method === 'full'
  const prepaidPence = prepaid ? Math.min(Math.round(num(appt?.amountPaid) * 100), pricePence || Infinity) : 0
  const venuePence = method === 'full' ? 0 : Math.max(0, pricePence - prepaidPence)
  const points = Math.floor((prepaidPence * cfg.pointsPerPoundPrepaid) / 100) + Math.floor((venuePence * cfg.pointsPerPoundVenue) / 100)
  return { points, prepaidPence, venuePence }
}

export const ledgerId = (appointmentId, type) => `${appointmentId}_${type}`
export const referralLedgerId = (referredUid, side) => `referral_${referredUid}_${side}`

/**
 * Decide which ledger entries an appointment needs. Idempotent: an appointment has at most
 * one `earn` and one `reverse` entry, and once reversed it never earns again.
 * `earn` / `reverse` are the existing ledger docs (or null). `appt` null = the booking was deleted.
 */
export function planAppointmentLoyalty({ appointmentId, appt, earn = null, reverse = null, now = new Date(), cfg = LOYALTY }) {
  if (reverse) return { action: 'none', reason: 'already-reversed' }
  if (earn) {
    if (!appt) return { action: 'reverse', entry: reverseEntry(appointmentId, earn, 'deleted', now) }
    if (appointmentOutcome(appt, now, cfg) === 'void') return { action: 'reverse', entry: reverseEntry(appointmentId, earn, 'cancelled', now) }
    // Fully refunded prepaid booking (Spot Slots lowers amountPaid by refunds).
    if (num(earn.prepaidPence) > 0 && pointsForAppointment(appt, cfg).prepaidPence === 0)
      return { action: 'reverse', entry: reverseEntry(appointmentId, earn, 'refunded', now) }
    // TODO(loyalty): partial refunds after completion keep the original points.
    return { action: 'none', reason: 'already-earned' }
  }
  if (!appt) return { action: 'none', reason: 'deleted' }
  if (!isEligible(appt, cfg)) return { action: 'none', reason: 'not-eligible' }
  const userId = customerOf(appt)
  if (!userId) return { action: 'none', reason: 'no-customer' }
  if (appointmentOutcome(appt, now, cfg) !== 'completed') return { action: 'none', reason: 'not-completed' }
  const p = pointsForAppointment(appt, cfg)
  if (p.points <= 0) return { action: 'none', reason: 'no-points' }
  return {
    action: 'earn',
    entry: {
      id: ledgerId(appointmentId, 'earn'),
      userId,
      type: 'earn',
      points: p.points,
      prepaidPence: p.prepaidPence,
      venuePence: p.venuePence,
      appointmentId,
      venueId: str(appt.barberId) || null,
      label: str(appt.barberName).slice(0, 120) || 'Booking',
      createdAt: now.toISOString(),
    },
  }
}

function reverseEntry(appointmentId, earn, reason, now) {
  return {
    id: ledgerId(appointmentId, 'reverse'),
    userId: earn.userId,
    type: 'reverse',
    points: -Math.abs(num(earn.points)),
    appointmentId,
    reason,
    label: earn.label || 'Booking',
    createdAt: now.toISOString(),
  }
}

/* ---------------------------------------------------------------- accounts */

export function emptyAccount() {
  return {
    points: 0,
    lifetimePoints: 0,
    creditPence: 0,
    referralCode: null,
    referredBy: null,
    referralCount: 0,
    referralRewardedCount: 0,
    recent: [],
  }
}

/** New account totals after ledger entries (points never go below 0 on the balance). */
export function applyEntries(account, entries, now = new Date()) {
  const a = { ...emptyAccount(), ...(account || {}) }
  let recent = Array.isArray(a.recent) ? [...a.recent] : []
  for (const e of entries) {
    const pts = Math.trunc(Number(e.points) || 0)
    const credit = Math.trunc(Number(e.creditPence) || 0)
    a.points = Math.max(0, a.points + pts)
    if (e.type === 'earn') a.lifetimePoints += pts
    if (e.type === 'reverse') a.lifetimePoints = Math.max(0, a.lifetimePoints + pts)
    a.creditPence = Math.max(0, a.creditPence + credit)
    const item = { id: e.id, type: e.type, label: e.label || '', createdAt: e.createdAt }
    if (pts) item.points = pts
    if (credit) item.creditPence = credit
    recent = [item, ...recent.filter((r) => r.id !== e.id)]
  }
  a.recent = recent.slice(0, RECENT_MAX)
  a.updatedAt = now.toISOString()
  return a
}

/* ---------------------------------------------------------------- referrals */

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O/1/I/L
export const REFERRAL_CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/

/** `rand()` returns 0..1 (inject a crypto source in production). */
export function generateReferralCode(rand) {
  let s = ''
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length) % CODE_ALPHABET.length]
  return s
}

export function normaliseReferralCode(input) {
  const c = str(input).trim().toUpperCase().replace(/[\s-]/g, '')
  return REFERRAL_CODE_RE.test(c) ? c : null
}

/**
 * Can `claimerUid` (signed up at `claimerCreatedMs`) be credited as referred by the code's owner?
 * One referral per referred user, no self-referral, new accounts only, and not after a booking
 * has already completed.
 */
export function checkReferralClaim({ claimerUid, ownerUid, claimerAccount, claimerCreatedMs, existingReferral = null, now = new Date(), cfg = LOYALTY }) {
  if (!ownerUid) return { ok: false, reason: 'unknown-code' }
  if (ownerUid === claimerUid) return { ok: false, reason: 'self-referral' }
  const acc = claimerAccount || {}
  if (existingReferral || acc.referredBy) return { ok: false, reason: 'already-referred' }
  if (num(acc.lifetimePoints) > 0) return { ok: false, reason: 'not-new' }
  const age = now.getTime() - Number(claimerCreatedMs)
  if (!Number.isFinite(age) || age > cfg.referralClaimWindowDays * 86400000) return { ok: false, reason: 'not-new' }
  return { ok: true }
}

/**
 * Credits owed when a referred user's first booking completes. The friend always gets theirs;
 * the referrer only while under referralMaxRewardsPerReferrer. A booking at the referrer's own
 * venue rewards nobody.
 */
export function planReferralReward({ referredUid, referral, referrerAccount, appt, now = new Date(), cfg = LOYALTY }) {
  if (!referral || referral.status !== 'pending' || !referral.referrerId) return { entries: [], status: null }
  if (referral.referrerId === referredUid) return { entries: [], status: 'blocked' }
  if (appt && str(appt.barberId) === referral.referrerId) return { entries: [], status: 'blocked' }
  const credit = cfg.referralCreditPence
  const at = now.toISOString()
  const entries = [
    { id: referralLedgerId(referredUid, 'referred'), userId: referredUid, type: 'referral', creditPence: credit, referredUserId: referredUid, label: 'Welcome credit — you were referred', createdAt: at },
  ]
  const capped = num(referrerAccount?.referralRewardedCount) >= cfg.referralMaxRewardsPerReferrer
  if (!capped)
    entries.push({ id: referralLedgerId(referredUid, 'referrer'), userId: referral.referrerId, type: 'referral', creditPence: credit, referredUserId: referredUid, label: 'A friend you referred booked', createdAt: at })
  return { entries, status: 'rewarded', referrerCapped: capped }
}

/* ---------------------------------------------------------------- redemption */

/** Pure check of whether `account` could redeem `rewardId`. Used by redeemReward() once it exists. */
export function planRedemption(account, rewardId, cfg = LOYALTY) {
  const reward = cfg.rewards.find((r) => r.id === rewardId)
  if (!reward) return { ok: false, reason: 'unknown-reward' }
  if (num(account?.points) < reward.points) return { ok: false, reason: 'not-enough-points', reward }
  return { ok: true, reward, entry: { type: 'redeem', points: -reward.points, rewardId: reward.id, valuePence: reward.valuePence } }
}

/**
 * THE single place points/credit become money off. Not built yet.
 * TODO(spotslots-voucher): once Spot Slots can issue a voucher / discount code for a customer,
 * do in one transaction: planRedemption() -> create the Spot Slots voucher (idempotency key =
 * ledger id) -> write a `redeem` ledger entry + applyEntries() on the account. Referral credit
 * (creditPence) is spent the same way. Expose it as callable `primpy_redeemReward`.
 */
export async function redeemReward() {
  throw new LoyaltyError('unimplemented', 'Redeeming rewards is coming soon.')
}

/* ---------------------------------------------------------------- Firestore service (inject db) */

const snapData = (s) => (s && s.exists ? s.data() : null)

/**
 * Bring one appointment's points (and, on a first completed booking, referral credit) up to date.
 * Safe to run any number of times for the same appointment state.
 */
export async function syncAppointmentLoyalty(db, appointmentId, appt, { now = new Date(), cfg = LOYALTY } = {}) {
  return db.runTransaction(async (tx) => {
    const earnRef = db.doc(`${COL.ledger}/${ledgerId(appointmentId, 'earn')}`)
    const revRef = db.doc(`${COL.ledger}/${ledgerId(appointmentId, 'reverse')}`)
    const [earnSnap, revSnap] = [await tx.get(earnRef), await tx.get(revRef)]
    const plan = planAppointmentLoyalty({ appointmentId, appt, earn: snapData(earnSnap), reverse: snapData(revSnap), now, cfg })
    if (plan.action === 'none') return plan

    const { id: _id, ...entry } = plan.entry
    const uid = entry.userId
    const accRef = db.doc(`${COL.accounts}/${uid}`)
    const account = snapData(await tx.get(accRef)) || emptyAccount()

    // A first completed booking by a referred user pays the referral.
    let reward = { entries: [], status: null }
    let refRef = null
    let referrerRef = null
    let referrerAccount = null
    if (plan.action === 'earn' && account.referredBy && num(account.lifetimePoints) === 0) {
      refRef = db.doc(`${COL.referrals}/${uid}`)
      const referral = snapData(await tx.get(refRef))
      if (referral?.status === 'pending') {
        referrerRef = db.doc(`${COL.accounts}/${referral.referrerId}`)
        referrerAccount = snapData(await tx.get(referrerRef)) || emptyAccount()
        reward = planReferralReward({ referredUid: uid, referral, referrerAccount, appt, now, cfg })
      }
    }

    // Writes (after all reads).
    tx.create(plan.action === 'reverse' ? revRef : earnRef, entry)
    const mine = reward.entries.filter((e) => e.userId === uid)
    const theirs = reward.entries.filter((e) => e.userId !== uid)
    tx.set(accRef, applyEntries(account, [plan.entry, ...mine], now))
    for (const e of reward.entries) {
      const { id: eid, ...rest } = e
      tx.create(db.doc(`${COL.ledger}/${eid}`), rest)
    }
    if (reward.status && refRef) {
      tx.set(refRef, { status: reward.status, rewardedAt: now.toISOString(), referrerCapped: !!reward.referrerCapped, appointmentId }, { merge: true })
    }
    if (referrerRef && theirs.length) {
      const next = applyEntries(referrerAccount, theirs, now)
      next.referralRewardedCount = num(referrerAccount.referralRewardedCount) + 1
      tx.set(referrerRef, next)
    }
    return { ...plan, referral: reward.status }
  })
}

/** The user's referral code, creating it (unique) on first need. */
export async function ensureReferralCode(db, uid, { rand = Math.random, now = new Date() } = {}) {
  const accRef = db.doc(`${COL.accounts}/${uid}`)
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateReferralCode(rand)
    const result = await db.runTransaction(async (tx) => {
      const account = snapData(await tx.get(accRef)) || emptyAccount()
      if (account.referralCode) return { code: account.referralCode, account }
      const codeRef = db.doc(`${COL.codes}/${code}`)
      if ((await tx.get(codeRef)).exists) return null
      tx.create(codeRef, { uid, createdAt: now.toISOString() })
      const next = { ...emptyAccount(), ...account, referralCode: code, updatedAt: now.toISOString() }
      tx.set(accRef, next)
      return { code, account: next }
    })
    if (result) return result
  }
  throw new LoyaltyError('resource-exhausted', 'Could not make a referral code. Try again.')
}

/** Record that `uid` signed up with `code`. One referral per referred user, ever. */
export async function claimReferral(db, uid, rawCode, { claimerCreatedMs, now = new Date(), cfg = LOYALTY } = {}) {
  const code = normaliseReferralCode(rawCode)
  if (!code) throw new LoyaltyError('invalid-argument', 'That invite code doesn’t look right.')
  return db.runTransaction(async (tx) => {
    const codeSnap = await tx.get(db.doc(`${COL.codes}/${code}`))
    const ownerUid = snapData(codeSnap)?.uid || null
    const accRef = db.doc(`${COL.accounts}/${uid}`)
    const refRef = db.doc(`${COL.referrals}/${uid}`)
    const account = snapData(await tx.get(accRef))
    const existing = snapData(await tx.get(refRef))
    const ownerRef = ownerUid ? db.doc(`${COL.accounts}/${ownerUid}`) : null
    const owner = ownerRef ? snapData(await tx.get(ownerRef)) || emptyAccount() : null
    const check = checkReferralClaim({ claimerUid: uid, ownerUid, claimerAccount: account, claimerCreatedMs, existingReferral: existing, now, cfg })
    if (!check.ok) throw new LoyaltyError('failed-precondition', CLAIM_MESSAGES[check.reason] || 'That invite code can’t be used.')
    const at = now.toISOString()
    tx.create(refRef, { referrerId: ownerUid, referredId: uid, code, status: 'pending', createdAt: at })
    tx.set(accRef, { ...emptyAccount(), ...(account || {}), referredBy: ownerUid, referredAt: at, updatedAt: at })
    tx.set(ownerRef, { ...owner, referralCount: num(owner.referralCount) + 1, updatedAt: at })
    return { ok: true, creditPence: cfg.referralCreditPence }
  })
}

export const CLAIM_MESSAGES = {
  'unknown-code': 'We couldn’t find that invite code.',
  'self-referral': 'You can’t use your own invite code.',
  'already-referred': 'You’ve already used an invite code.',
  'not-new': 'Invite codes are for new Primpy accounts.',
}

/** Appointment ids whose date is within the sweep window and that may have just finished. */
export function sweepDateRange(now = new Date(), cfg = LOYALTY) {
  const today = londonNow(now).date
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - cfg.sweepLookbackDays * 86400000).toISOString().slice(0, 10)
  return { from, to: today }
}
