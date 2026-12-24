import { auth } from '../firebase';
import payConfig from '../config/pay.config.json';

/**
 * The venue's Primpy plan (a fixed-price subscription) through the shared londonprojects
 * stripe-kit payments Worker (londonprojects/tempwork PR #2, folder stripe-kit/). Primpy holds no
 * Stripe key for this: the Worker does, verifies the Firebase ID token and keeps the plan record.
 *
 * `createPayClient` below is a copy of stripe-kit/pay/src/client.ts (@londonprojects/pay 0.1.0),
 * vendored because the package isn't published yet. When it is: `npm i @londonprojects/pay` and
 * import `createPayClient` from it instead. Keep this file's behaviour identical until then.
 *
 * Off unless VITE_PRIMPY_VENUE_PLAN=true AND pay.config.json has no REPLACE placeholders.
 */
export interface PayConfig {
  app: string;
  workerUrl: string;
  store?: string;
  prices: Record<string, string>;
}
export interface PlanState {
  plan: string;
  status: string;
  priceId: string | null;
  currentPeriodEnd: number | null;
  stripeCustomerId: string | null;
  cancelAtPeriodEnd?: boolean;
}
export const FREE_PLAN: PlanState = { plan: 'free', status: 'none', priceId: null, currentPeriodEnd: null, stripeCustomerId: null };
/** Statuses that still count as subscribed (past_due is a grace period). Same as the kit. */
export const ENTITLED_STATUSES = ['active', 'trialing', 'past_due'];

export class PayError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type GetToken = () => Promise<string | null | undefined> | string | null | undefined;

export function createPayClient(config: PayConfig, getToken: GetToken, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
  const base = config.workerUrl.replace(/\/+$/, '');
  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await getToken();
    if (!token) throw new PayError(401, 'Not signed in');
    const r = await fetchImpl(`${base}${path}`, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${token}` } });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new PayError(r.status, j?.error || `Payments error ${r.status}`);
    return j as T;
  }
  return {
    config,
    async getPlan(): Promise<PlanState> {
      return { ...FREE_PLAN, ...(await call<PlanState>(`/plan?app=${encodeURIComponent(config.app)}`)) };
    },
    async checkoutUrl(priceKey: string, opts: { email?: string } = {}): Promise<string> {
      const priceId = config.prices[priceKey];
      if (!priceId) throw new PayError(400, `No price "${priceKey}" in pay.config.json`);
      return (await call<{ url: string }>('/checkout', { method: 'POST', body: JSON.stringify({ app: config.app, priceKey, priceId, email: opts.email }) })).url;
    },
    async portalUrl(): Promise<string> {
      return (await call<{ url: string }>('/portal', { method: 'POST', body: JSON.stringify({ app: config.app }) })).url;
    },
  };
}

/** True once the flag is on and pay.config.json has real values. */
export function venuePlanReady(config: PayConfig = payConfig, flag: string | undefined = import.meta.env.VITE_PRIMPY_VENUE_PLAN): boolean {
  return flag === 'true' && !JSON.stringify(config).includes('REPLACE') && /^https:\/\//.test(config.workerUrl);
}

export const VENUE_PLAN_KEY = 'venue_monthly';
export const venuePlan = createPayClient(payConfig, () => auth.currentUser?.getIdToken());
export const isSubscribed = (s: PlanState | null) => !!s && s.plan !== 'free' && ENTITLED_STATUSES.includes(s.status);
