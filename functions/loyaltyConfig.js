/**
 * Primpy Rewards + Refer a friend settings (agent LOYALTY).
 *
 * MIRRORED in src/config/loyalty.ts for the web app. test/loyalty.test.js checks the two
 * files carry the same numbers, so change both together.
 *
 * Reward thresholds and the referral amount are DEFAULTS the owner can change.
 */
export const LOYALTY = {
  /** Points per £1 paid online by card (paymentMethod deposit | full, on amountPaid). */
  pointsPerPoundPrepaid: 3,
  /** Points per £1 paid at the venue (pay-at-venue bookings, and the unpaid rest of a deposit booking). */
  pointsPerPoundVenue: 1,
  /** Vouchers points can be turned into. Default values, owner can change. */
  rewards: [
    { id: 'voucher-10', points: 1500, valuePence: 1000 },
    { id: 'voucher-25', points: 2500, valuePence: 2500 },
  ],
  /** Credit each side of a referral earns when the friend's first booking completes. */
  referralCreditPence: 500,
  /** Most referrals one person can be rewarded for. */
  referralMaxRewardsPerReferrer: 20,
  /** A new account may claim a referral code only this many days after signing up. */
  referralClaimWindowDays: 30,
  /** Minutes assumed for a booking with no duration when deciding it has finished. */
  defaultDurationMinutes: 60,
  /** How far back (days) the hourly sweep looks for bookings whose time has passed. */
  sweepLookbackDays: 7,
  /** Bookings from these `source` values earn points (Primpy web + Primpy's Spot Slots checkout). */
  eligibleSources: ['primpy-web', 'spotslots-webhook'],
}
