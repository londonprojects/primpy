/**
 * VENDORED from londonprojects/platform packages/payments (src/fees.ts + src/connect.ts) at
 * commit 3306c25, converted to plain ESM JavaScript for this Functions codebase. The platform
 * README's "vendored, built copy behind a flag (default off)" is the documented way apps take it
 * until the package is published.
 *
 * Local changes (both additive, both worth upstreaming):
 *   - createHostTransfer: optional `sourceTransaction` (Stripe `source_transaction`), so a payout
 *     is tied to the charge that funded it and can run before that charge's funds are available.
 *   - createHostTransfer: optional `idempotencyKey` (default unchanged: `payout_<bookingId>`).
 *
 * Do not edit anything else here; change it upstream and re-vendor.
 */

/** @typedef {{ platformFeePercent:number, serviceFeePercent:number, stripeFeePercent:number, stripeFeeFixedMinor:number, stripeFeeOn:'base'|'subtotal', rounding:'minor'|'none', hostPayout:'base-minus-fee'|'base-times-share', rateArithmetic?:'divide'|'decimal', currency:string }} FeeModel */

function rateFn(m) {
  return m.rateArithmetic === 'decimal' ? (p) => Number((p / 100).toPrecision(12)) : (p) => p / 100
}

/**
 * Work out a booking's fees from a base price (major units) and a brand fee model.
 * @param {number} baseCost
 * @param {FeeModel} m
 */
export function calculateFees(baseCost, m) {
  const rate = rateFn(m)
  if (m.rounding === 'minor') {
    const base = Math.round(Number(baseCost) * 100)
    if (!Number.isFinite(base) || base <= 0) throw new Error('Invalid base cost')
    const serviceFee = Math.round(base * rate(m.serviceFeePercent))
    const subtotal = base + serviceFee
    const feeBase = m.stripeFeeOn === 'subtotal' ? subtotal : base
    const stripeFee = Math.round(feeBase * rate(m.stripeFeePercent) + m.stripeFeeFixedMinor)
    const platformFee = Math.round(base * rate(m.platformFeePercent))
    const minor = { baseCost: base, serviceFee, stripeFee, platformFee, total: subtotal + stripeFee, hostPayout: base - platformFee }
    return {
      baseCost: base / 100,
      serviceFee: serviceFee / 100,
      stripeFee: stripeFee / 100,
      platformFee: platformFee / 100,
      total: minor.total / 100,
      hostPayout: minor.hostPayout / 100,
      minor,
    }
  }
  const base = Number(baseCost) || 0
  const serviceFee = base * rate(m.serviceFeePercent)
  const subtotal = base + serviceFee
  const feeBase = m.stripeFeeOn === 'subtotal' ? subtotal : base
  const stripeFee = feeBase * rate(m.stripeFeePercent) + m.stripeFeeFixedMinor / 100
  const platformFee = base * rate(m.platformFeePercent)
  const hostPayout = m.hostPayout === 'base-times-share' ? base * rate(100 - m.platformFeePercent) : base - platformFee
  const total = m.stripeFeeOn === 'base' ? base + stripeFee + serviceFee : subtotal + stripeFee
  return { baseCost: base, serviceFee, stripeFee, platformFee, total, hostPayout }
}

/** Platform commission in minor units for a base amount in minor units. */
export function platformFeeMinor(baseMinor, m) {
  return Math.round(baseMinor * rateFn(m)(m.platformFeePercent))
}

/**
 * @param {{ transfers: { create(p: object, o?: object): Promise<{id:string, amount:number}> } }} stripe
 * @param {{ amountMinor:number, currency:string, destination:string, bookingId:string, metadata?:Record<string,string>,
 *   description?:string, transferGroup?:string|null, sourceTransaction?:string|null, idempotencyKey?:string }} args
 */
export async function createHostTransfer(stripe, args) {
  if (!Number.isInteger(args.amountMinor) || args.amountMinor <= 0) throw new Error('amountMinor must be a positive integer')
  const params = { amount: args.amountMinor, currency: args.currency, destination: args.destination }
  if (args.description) params.description = args.description
  const group = args.transferGroup === undefined ? `booking_${args.bookingId}` : args.transferGroup
  if (group) params.transfer_group = group
  if (args.sourceTransaction) params.source_transaction = args.sourceTransaction // local addition
  params.metadata = { bookingId: args.bookingId, ...(args.metadata ?? {}) }
  const t = await stripe.transfers.create(params, { idempotencyKey: args.idempotencyKey ?? `payout_${args.bookingId}` })
  return { transferId: t.id, amountMinor: t.amount }
}

/** @param {{ accounts: { create(p: object, o?: object): Promise<{id:string}> } }} stripe */
export async function createExpressAccount(stripe, args) {
  const acct = await stripe.accounts.create({
    type: 'express',
    country: args.country ?? 'GB',
    email: args.email,
    capabilities: { transfers: { requested: true } },
    metadata: { brand: args.brand, userId: args.userId },
  })
  return acct.id
}

/** @param {{ accountLinks: { create(p: object): Promise<{url:string}> } }} stripe */
export async function createOnboardingLink(stripe, args) {
  const link = await stripe.accountLinks.create({ account: args.accountId, refresh_url: args.refreshUrl, return_url: args.returnUrl, type: 'account_onboarding' })
  return link.url
}
