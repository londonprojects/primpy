/**
 * Primpy card payments switch (default OFF). Both must be set for the deposit / pay-in-full
 * options, saved cards and the venue's Primpy payouts card to appear:
 *   VITE_PRIMPY_PAYMENTS=true
 *   VITE_STRIPE_PUBLISHABLE_KEY=pk_test_…   (test mode only; a pk_live_ key keeps it off)
 * The server has its own switch (PRIMPY_PAYMENTS_ENABLED in functions/.env) and refuses while off.
 */
export const STRIPE_PUBLISHABLE_KEY = (import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ?? '').trim();

export function paymentsOn(env: { flag?: string; key?: string } = { flag: import.meta.env.VITE_PRIMPY_PAYMENTS, key: STRIPE_PUBLISHABLE_KEY }): boolean {
  return env.flag === 'true' && /^pk_test_[A-Za-z0-9]+$/.test(env.key ?? '');
}

export const ONLINE_PAYMENTS = paymentsOn();
