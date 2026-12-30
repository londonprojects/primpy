/**
 * PRIMPY'S FEE TO VENUES: the one place it is defined.
 *
 * Used by checkout and payouts (functions/payments.js, functions/index.js) and imported as-is by
 * the website and the app (src/config/fees.ts re-exports this file; the Capacitor app ships the
 * same web build). Change the numbers here and every place follows, including the copy.
 *
 *   - Free to list, no monthly fee.
 *   - A new client's first paid Primpy booking with a venue: 15% of what the venue keeps from
 *     it, never more than £9.
 *   - Every later booking from that client: no commission. The venue pays only the card fee
 *     Stripe charges for taking the payment.
 *
 * The customer always pays exactly the listed price (or the venue's deposit of it). The fee comes
 * out of the venue's payout, never added on top.
 *
 * Plain JS with no imports so both Node (Cloud Functions) and Vite (site/app) can load it.
 * Amounts are integer pence.
 */

export const FEE_POLICY = Object.freeze({
  currency: 'gbp',
  listingFeeMinor: 0,
  monthlyFeeMinor: 0,
  /** Commission on a new client's first paid Primpy booking with a venue. */
  newClientPercent: 15,
  /** ...and never more than this. */
  newClientCapMinor: 900,
  /** Commission on every later booking from the same client. */
  repeatClientPercent: 0,
  /** Repeat bookings: the venue pays the card processing fee and nothing else. */
  venuePaysCardFee: true,
})

/** The line on primpy.app/for-business and in the app. Built from the numbers above. */
export const FEE_PROMISE = `Free to list. Never more than £${FEE_POLICY.newClientCapMinor / 100} to bring you a new client. After that, just the card fee.`

const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : 0)

/** Primpy's commission on `amountMinor` (what the venue keeps from the booking). */
export function commissionMinor(amountMinor, { newClient }) {
  const amount = posInt(amountMinor)
  if (!amount) return 0
  if (!newClient) return Math.round((amount * FEE_POLICY.repeatClientPercent) / 100)
  return Math.min(Math.round((amount * FEE_POLICY.newClientPercent) / 100), FEE_POLICY.newClientCapMinor)
}

/**
 * What the venue is paid from a card booking: what Primpy kept from the customer, less the
 * commission, less the card fee Stripe charged (when the venue pays it). Never below zero.
 * Returns the parts so the ledger and the venue's payout page can show them.
 */
export function venuePayout({ keptMinor, newClient, cardFeeMinor = 0 }) {
  const kept = posInt(keptMinor)
  const commission = commissionMinor(kept, { newClient })
  const cardFee = FEE_POLICY.venuePaysCardFee ? Math.min(posInt(cardFeeMinor), kept - commission) : 0
  return { keptMinor: kept, commissionMinor: commission, cardFeeMinor: cardFee, payoutMinor: Math.max(0, kept - commission - cardFee) }
}
