/**
 * Primpy's fee to venues, for the site and the app. Not a copy: this re-exports
 * functions/feePolicy.js, the same file checkout and payouts use.
 */
export { FEE_POLICY, FEE_PROMISE, commissionMinor, venuePayout } from '../../functions/feePolicy.js';
