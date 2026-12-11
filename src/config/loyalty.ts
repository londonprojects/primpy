/**
 * Primpy Rewards + Refer a friend settings (agent LOYALTY).
 *
 * MIRRORS functions/loyaltyConfig.js (the server is the source of truth for what is awarded;
 * these values only drive the UI). functions/test/loyalty.test.js fails if the two drift.
 * Reward thresholds and the referral amount are DEFAULTS the owner can change.
 */
export interface LoyaltyReward {
  id: string;
  points: number;
  valuePence: number;
}

export const LOYALTY = {
  pointsPerPoundPrepaid: 3,
  pointsPerPoundVenue: 1,
  rewards: [
    { id: 'voucher-10', points: 1500, valuePence: 1000 },
    { id: 'voucher-25', points: 2500, valuePence: 2500 },
  ] as LoyaltyReward[],
  referralCreditPence: 500,
  referralMaxRewardsPerReferrer: 20,
  referralClaimWindowDays: 30,
} as const;

/** Points a booking of `amount` (£) would earn. `prepaid` = paid online by card. */
export function pointsFor(amount: number, prepaid: boolean): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const rate = prepaid ? LOYALTY.pointsPerPoundPrepaid : LOYALTY.pointsPerPoundVenue;
  return Math.floor((Math.round(amount * 100) * rate) / 100);
}

/** The next reward above `points`, or the top one once every reward is reachable. */
export function nextReward(points: number): LoyaltyReward {
  const sorted = [...LOYALTY.rewards].sort((a, b) => a.points - b.points);
  return sorted.find((r) => r.points > points) ?? sorted[sorted.length - 1];
}
