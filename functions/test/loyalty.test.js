import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  LOYALTY,
  COL,
  appointmentOutcome,
  applyEntries,
  checkReferralClaim,
  claimReferral,
  customerOf,
  emptyAccount,
  ensureReferralCode,
  generateReferralCode,
  hasEnded,
  normaliseReferralCode,
  planAppointmentLoyalty,
  planRedemption,
  planReferralReward,
  pointsForAppointment,
  redeemReward,
  sweepDateRange,
  syncAppointmentLoyalty,
} from '../loyalty.js'

// 2026-12-11 12:00 London (GMT in winter, so UTC == London).
const NOW = new Date(Date.UTC(2026, 11, 11, 12, 0, 0))
const base = {
  customerId: 'cust',
  userId: 'cust',
  barberId: 'venue',
  barberName: 'Belle',
  source: 'primpy-web',
  date: '2026-12-10',
  time: '10:00',
  duration: 60,
  status: 'scheduled',
  price: 45,
  paymentMethod: 'venue',
  amountPaid: 0,
}

/* ------------------------------------------------------------- config parity */

test('src/config/loyalty.ts mirrors functions/loyaltyConfig.js', () => {
  const ts = readFileSync(fileURLToPath(new URL('../../src/config/loyalty.ts', import.meta.url)), 'utf8')
  const pick = (key) => Number(new RegExp(`${key}:\\s*([0-9_]+)`).exec(ts)?.[1]?.replace(/_/g, ''))
  for (const key of ['pointsPerPoundPrepaid', 'pointsPerPoundVenue', 'referralCreditPence', 'referralMaxRewardsPerReferrer', 'referralClaimWindowDays'])
    assert.equal(pick(key), LOYALTY[key], key)
  for (const r of LOYALTY.rewards) {
    const m = new RegExp(`id:\\s*'${r.id}',\\s*points:\\s*([0-9_]+),\\s*valuePence:\\s*([0-9_]+)`).exec(ts)
    assert.ok(m, `reward ${r.id} in src/config/loyalty.ts`)
    assert.equal(Number(m[1].replace(/_/g, '')), r.points)
    assert.equal(Number(m[2].replace(/_/g, '')), r.valuePence)
  }
})

/* ------------------------------------------------------------- earn amounts */

test('points: pay at venue earns 1 pt per £1 of the price', () => {
  assert.deepEqual(pointsForAppointment(base), { points: 45, prepaidPence: 0, venuePence: 4500 })
  assert.equal(pointsForAppointment({ ...base, price: 45.99 }).points, 45)
  assert.equal(pointsForAppointment({ ...base, price: '£30' }).points, 30)
  assert.equal(pointsForAppointment({ ...base, paymentMethod: undefined }).points, 45)
})

test('points: paid in full by card earns 3 pts per £1 on amountPaid', () => {
  assert.equal(pointsForAppointment({ ...base, paymentMethod: 'full', amountPaid: 45 }).points, 135)
  // Partly refunded full payment: only what was kept, nothing for the unpaid rest.
  assert.equal(pointsForAppointment({ ...base, paymentMethod: 'full', amountPaid: 20 }).points, 60)
  // amountPaid can't count for more than the price.
  assert.equal(pointsForAppointment({ ...base, paymentMethod: 'full', amountPaid: 60 }).points, 135)
})

test('points: deposit earns 3x on the deposit and 1x on the rest paid at the venue', () => {
  const p = pointsForAppointment({ ...base, paymentMethod: 'deposit', amountPaid: 9 })
  assert.deepEqual(p, { points: 27 + 36, prepaidPence: 900, venuePence: 3600 })
  // Deposit not paid yet (webhook pending) — everything counts at the venue rate.
  assert.equal(pointsForAppointment({ ...base, paymentMethod: 'deposit', amountPaid: 0 }).points, 45)
})

test('points: zero / bad prices earn nothing', () => {
  assert.equal(pointsForAppointment({ ...base, price: 0 }).points, 0)
  assert.equal(pointsForAppointment({ ...base, price: 'free' }).points, 0)
  assert.equal(pointsForAppointment({ ...base, price: -10 }).points, 0)
})

/* ------------------------------------------------------------- completion */

test('outcome: completed status, time passed, cancelled, no-show, upcoming', () => {
  assert.equal(appointmentOutcome({ ...base, status: 'completed', date: '2027-01-01' }, NOW), 'completed')
  assert.equal(appointmentOutcome(base, NOW), 'completed') // yesterday, still "scheduled"
  assert.equal(appointmentOutcome({ ...base, status: 'confirmed' }, NOW), 'completed') // Spot Slots webhook status
  assert.equal(appointmentOutcome({ ...base, status: 'cancelled' }, NOW), 'void')
  assert.equal(appointmentOutcome({ ...base, status: 'no-show' }, NOW), 'void')
  assert.equal(appointmentOutcome({ ...base, status: 'noshow' }, NOW), 'void')
  assert.equal(appointmentOutcome({ ...base, status: 'rescheduled' }, NOW), 'pending')
  assert.equal(appointmentOutcome({ ...base, date: '2026-12-12' }, NOW), 'pending')
})

test('hasEnded uses start + duration in London time', () => {
  const today = { ...base, date: '2026-12-11' }
  assert.equal(hasEnded({ ...today, time: '10:00', duration: 120 }, NOW), true) // ends 12:00
  assert.equal(hasEnded({ ...today, time: '10:30', duration: 120 }, NOW), false)
  assert.equal(hasEnded({ ...today, time: '11:00', duration: undefined }, NOW), true) // default 60
  assert.equal(hasEnded({ ...today, time: 'bad' }, NOW), false)
  assert.equal(hasEnded({ ...today, date: 'nope' }, NOW), false)
  // Summer: 2026-07-01 11:30 UTC is 12:30 BST.
  const summer = new Date(Date.UTC(2026, 6, 1, 11, 30))
  assert.equal(hasEnded({ ...base, date: '2026-07-01', time: '11:00', duration: 60 }, summer), true)
  assert.equal(hasEnded({ ...base, date: '2026-07-01', time: '11:31', duration: 60 }, summer), false)
})

test('customerOf prefers customerId and refuses paths', () => {
  assert.equal(customerOf({ customerId: 'a', userId: 'b' }), 'a')
  assert.equal(customerOf({ userId: 'b' }), 'b')
  assert.equal(customerOf({ customerId: null }), null)
  assert.equal(customerOf({ customerId: 'a/b' }), null)
})

/* ------------------------------------------------------------- plan: earn / reverse / idempotency */

test('plan: earn once for a completed eligible booking', () => {
  const plan = planAppointmentLoyalty({ appointmentId: 'a1', appt: base, now: NOW })
  assert.equal(plan.action, 'earn')
  assert.equal(plan.entry.id, 'a1_earn')
  assert.equal(plan.entry.userId, 'cust')
  assert.equal(plan.entry.points, 45)
  // Same state again with the earn entry present -> nothing.
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: base, earn: plan.entry, now: NOW }).action, 'none')
})

test('plan: nothing for upcoming, Snip-app, guest-less or free bookings', () => {
  const none = (appt) => planAppointmentLoyalty({ appointmentId: 'a', appt, now: NOW })
  assert.equal(none({ ...base, date: '2026-12-20' }).reason, 'not-completed')
  assert.equal(none({ ...base, source: undefined }).reason, 'not-eligible')
  assert.equal(none({ ...base, source: 'snip' }).reason, 'not-eligible')
  assert.equal(none({ ...base, customerId: null, userId: null }).reason, 'no-customer')
  assert.equal(none({ ...base, price: 0 }).reason, 'no-points')
  assert.equal(none({ ...base, status: 'cancelled' }).reason, 'not-completed')
  assert.equal(none(null).reason, 'deleted')
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a', appt: { ...base, source: 'spotslots-webhook', status: 'confirmed' }, now: NOW }).action, 'earn')
})

test('plan: reverse on cancel, no-show, delete, full refund — once', () => {
  const earn = planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, paymentMethod: 'full', amountPaid: 45 }, now: NOW }).entry
  assert.equal(earn.points, 135)
  const cancelled = planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, status: 'cancelled' }, earn, now: NOW })
  assert.equal(cancelled.action, 'reverse')
  assert.equal(cancelled.entry.id, 'a1_reverse')
  assert.equal(cancelled.entry.points, -135)
  assert.equal(cancelled.entry.userId, 'cust')
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, status: 'no-show' }, earn, now: NOW }).entry.reason, 'cancelled')
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: null, earn, now: NOW }).entry.reason, 'deleted')
  const refunded = planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, status: 'completed', paymentMethod: 'full', amountPaid: 0 }, earn, now: NOW })
  assert.equal(refunded.entry.reason, 'refunded')
  // Partial refund keeps the points.
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, paymentMethod: 'full', amountPaid: 20 }, earn, now: NOW }).action, 'none')
  // Once reversed: never reverses again, never re-earns (even if "un-cancelled").
  const reverse = cancelled.entry
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, status: 'cancelled' }, earn, reverse, now: NOW }).action, 'none')
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: base, earn, reverse, now: NOW }).action, 'none')
})

test('plan: a cancel before completion earns and reverses nothing', () => {
  assert.equal(planAppointmentLoyalty({ appointmentId: 'a1', appt: { ...base, status: 'cancelled' }, now: NOW }).action, 'none')
})

/* ------------------------------------------------------------- accounts */

test('applyEntries keeps totals, lifetime and a short recent list', () => {
  let a = applyEntries(null, [{ id: 'x_earn', type: 'earn', points: 100, label: 'A', createdAt: '1' }], NOW)
  assert.equal(a.points, 100)
  assert.equal(a.lifetimePoints, 100)
  a = applyEntries(a, [{ id: 'x_reverse', type: 'reverse', points: -100, label: 'A', createdAt: '2' }], NOW)
  assert.equal(a.points, 0)
  assert.equal(a.lifetimePoints, 0)
  a = applyEntries(a, [{ id: 'r', type: 'referral', creditPence: 500, label: 'R', createdAt: '3' }], NOW)
  assert.equal(a.creditPence, 500)
  assert.equal(a.recent[0].id, 'r')
  assert.equal(a.recent.length, 3)
  for (let i = 0; i < 30; i++) a = applyEntries(a, [{ id: `e${i}`, type: 'earn', points: 1, createdAt: String(i) }], NOW)
  assert.equal(a.recent.length, 12)
  // Balance never goes negative even if points were already spent.
  assert.equal(applyEntries({ points: 10 }, [{ id: 'z', type: 'reverse', points: -50 }], NOW).points, 0)
})

/* ------------------------------------------------------------- referral codes & claims */

test('referral codes: 6 unambiguous characters, normalised input', () => {
  let i = 0
  const seq = [0, 0.1, 0.5, 0.9, 0.99, 0.3]
  const code = generateReferralCode(() => seq[i++ % seq.length])
  assert.match(code, /^[A-HJKMNP-Z2-9]{6}$/)
  assert.equal(normaliseReferralCode(' abc-d2e '), 'ABCD2E')
  assert.equal(normaliseReferralCode('abcd 2e'), 'ABCD2E')
  assert.equal(normaliseReferralCode('ABCD0E'), null) // 0 not in alphabet
  assert.equal(normaliseReferralCode('ABCDE'), null)
  assert.equal(normaliseReferralCode(null), null)
})

test('checkReferralClaim: self, repeat, old accounts, existing bookings', () => {
  const ok = { claimerUid: 'new', ownerUid: 'friend', claimerAccount: null, claimerCreatedMs: NOW.getTime() - 3600e3, now: NOW }
  assert.equal(checkReferralClaim(ok).ok, true)
  assert.equal(checkReferralClaim({ ...ok, ownerUid: null }).reason, 'unknown-code')
  assert.equal(checkReferralClaim({ ...ok, ownerUid: 'new' }).reason, 'self-referral')
  assert.equal(checkReferralClaim({ ...ok, claimerAccount: { referredBy: 'x' } }).reason, 'already-referred')
  assert.equal(checkReferralClaim({ ...ok, existingReferral: { referrerId: 'x' } }).reason, 'already-referred')
  assert.equal(checkReferralClaim({ ...ok, claimerAccount: { lifetimePoints: 5 } }).reason, 'not-new')
  assert.equal(checkReferralClaim({ ...ok, claimerCreatedMs: NOW.getTime() - 31 * 86400e3 }).reason, 'not-new')
  assert.equal(checkReferralClaim({ ...ok, claimerCreatedMs: undefined }).reason, 'not-new')
})

test('planReferralReward: both get credit, cap on the referrer, own-venue blocked', () => {
  const referral = { referrerId: 'friend', status: 'pending' }
  const r = planReferralReward({ referredUid: 'new', referral, referrerAccount: { referralRewardedCount: 0 }, appt: base, now: NOW })
  assert.equal(r.status, 'rewarded')
  assert.deepEqual(r.entries.map((e) => [e.id, e.userId, e.creditPence]), [
    ['referral_new_referred', 'new', 500],
    ['referral_new_referrer', 'friend', 500],
  ])
  const capped = planReferralReward({ referredUid: 'new', referral, referrerAccount: { referralRewardedCount: LOYALTY.referralMaxRewardsPerReferrer }, appt: base, now: NOW })
  assert.equal(capped.referrerCapped, true)
  assert.deepEqual(capped.entries.map((e) => e.userId), ['new'])
  assert.equal(planReferralReward({ referredUid: 'new', referral, referrerAccount: {}, appt: { ...base, barberId: 'friend' }, now: NOW }).status, 'blocked')
  assert.equal(planReferralReward({ referredUid: 'new', referral: { ...referral, status: 'rewarded' }, referrerAccount: {}, appt: base }).entries.length, 0)
  assert.equal(planReferralReward({ referredUid: 'new', referral: null }).entries.length, 0)
})

/* ------------------------------------------------------------- redemption stays stubbed */

test('planRedemption checks the balance; redeemReward is not built yet', async () => {
  assert.equal(planRedemption({ points: 1499 }, 'voucher-10').reason, 'not-enough-points')
  assert.equal(planRedemption({ points: 1500 }, 'voucher-10').ok, true)
  assert.equal(planRedemption({ points: 1500 }, 'voucher-10').entry.points, -1500)
  assert.equal(planRedemption({ points: 9999 }, 'nope').reason, 'unknown-reward')
  await assert.rejects(redeemReward(), /coming soon/)
})

test('sweepDateRange covers the lookback window in London dates', () => {
  assert.deepEqual(sweepDateRange(NOW), { from: '2026-12-04', to: '2026-12-11' })
})

/* ------------------------------------------------------------- service, against a tiny in-memory Firestore */

function fakeDb() {
  const store = new Map()
  const ref = (path) => ({ path, id: path.split('/').pop() })
  const snap = (path) => ({ exists: store.has(path), data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined) })
  return {
    store,
    doc: ref,
    async runTransaction(fn) {
      const writes = []
      const tx = {
        get: async (r) => snap(r.path),
        create: (r, data) => writes.push(() => {
          if (store.has(r.path)) throw new Error(`ALREADY_EXISTS ${r.path}`)
          store.set(r.path, structuredClone(data))
        }),
        set: (r, data, opt) => writes.push(() => store.set(r.path, opt?.merge ? { ...(store.get(r.path) || {}), ...structuredClone(data) } : structuredClone(data))),
      }
      const out = await fn(tx)
      for (const w of writes) w()
      return out
    },
  }
}
const get = (db, p) => db.store.get(p)

test('service: earn is idempotent across repeated trigger runs, then reverses once', async () => {
  const db = fakeDb()
  const appt = { ...base, paymentMethod: 'deposit', amountPaid: 9 }
  assert.equal((await syncAppointmentLoyalty(db, 'a1', appt, { now: NOW })).action, 'earn')
  assert.equal((await syncAppointmentLoyalty(db, 'a1', appt, { now: NOW })).action, 'none')
  assert.equal((await syncAppointmentLoyalty(db, 'a1', { ...appt, status: 'completed' }, { now: NOW })).action, 'none')
  assert.equal(get(db, `${COL.accounts}/cust`).points, 63)
  assert.equal(get(db, `${COL.ledger}/a1_earn`).type, 'earn')
  await syncAppointmentLoyalty(db, 'a1', { ...appt, status: 'cancelled' }, { now: NOW })
  await syncAppointmentLoyalty(db, 'a1', { ...appt, status: 'cancelled' }, { now: NOW })
  assert.equal(get(db, `${COL.accounts}/cust`).points, 0)
  assert.equal(get(db, `${COL.ledger}/a1_reverse`).points, -63)
  assert.equal([...db.store.keys()].filter((k) => k.startsWith(COL.ledger)).length, 2)
})

test('service: referral code is created once and claims pay out on the first completed booking', async () => {
  const db = fakeDb()
  const { code } = await ensureReferralCode(db, 'friend', { now: NOW })
  assert.equal((await ensureReferralCode(db, 'friend', { now: NOW })).code, code)
  assert.equal(get(db, `${COL.codes}/${code}`).uid, 'friend')

  const created = NOW.getTime() - 60e3
  await assert.rejects(claimReferral(db, 'friend', code, { claimerCreatedMs: created, now: NOW }), /own invite code/)
  await assert.rejects(claimReferral(db, 'new', 'ZZZZZZ', { claimerCreatedMs: created, now: NOW }), /couldn’t find/)
  await assert.rejects(claimReferral(db, 'new', 'bad', { claimerCreatedMs: created, now: NOW }), /doesn’t look right/)
  assert.equal((await claimReferral(db, 'new', code.toLowerCase(), { claimerCreatedMs: created, now: NOW })).ok, true)
  await assert.rejects(claimReferral(db, 'new', code, { claimerCreatedMs: created, now: NOW }), /already used/)
  assert.equal(get(db, `${COL.accounts}/friend`).referralCount, 1)
  assert.equal(get(db, `${COL.referrals}/new`).status, 'pending')

  // Upcoming booking: nothing yet.
  const appt = { ...base, customerId: 'new', userId: 'new' }
  await syncAppointmentLoyalty(db, 'b0', { ...appt, date: '2026-12-20' }, { now: NOW })
  assert.equal(get(db, `${COL.accounts}/new`).creditPence, 0)

  // First completed booking: points + £5 each.
  await syncAppointmentLoyalty(db, 'b1', appt, { now: NOW })
  await syncAppointmentLoyalty(db, 'b1', appt, { now: NOW })
  assert.equal(get(db, `${COL.accounts}/new`).creditPence, 500)
  assert.equal(get(db, `${COL.accounts}/new`).points, 45)
  assert.equal(get(db, `${COL.accounts}/friend`).creditPence, 500)
  assert.equal(get(db, `${COL.accounts}/friend`).referralRewardedCount, 1)
  assert.equal(get(db, `${COL.referrals}/new`).status, 'rewarded')

  // Second booking: points only, no more referral credit.
  await syncAppointmentLoyalty(db, 'b2', appt, { now: NOW })
  assert.equal(get(db, `${COL.accounts}/new`).creditPence, 500)
  assert.equal(get(db, `${COL.accounts}/friend`).creditPence, 500)
  assert.equal(get(db, `${COL.accounts}/new`).points, 90)

  // After a completed booking, a late claim is refused.
  const late = fakeDb()
  const c2 = (await ensureReferralCode(late, 'friend', { now: NOW })).code
  await syncAppointmentLoyalty(late, 'z', { ...base, customerId: 'old', userId: 'old' }, { now: NOW })
  await assert.rejects(claimReferral(late, 'old', c2, { claimerCreatedMs: created, now: NOW }), /new Primpy accounts/)
})

test('service: referrer cap stops the referrer credit but not the friend’s', async () => {
  const db = fakeDb()
  const { code } = await ensureReferralCode(db, 'friend', { now: NOW })
  db.store.set(`${COL.accounts}/friend`, { ...emptyAccount(), referralCode: code, referralRewardedCount: LOYALTY.referralMaxRewardsPerReferrer })
  await claimReferral(db, 'new', code, { claimerCreatedMs: NOW.getTime(), now: NOW })
  await syncAppointmentLoyalty(db, 'b1', { ...base, customerId: 'new' }, { now: NOW })
  assert.equal(get(db, `${COL.accounts}/new`).creditPence, 500)
  assert.equal(get(db, `${COL.accounts}/friend`).creditPence, 0)
  assert.equal(get(db, `${COL.referrals}/new`).referrerCapped, true)
})
