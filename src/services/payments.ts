import { httpsCallable } from 'firebase/functions';
import type { Stripe } from '@stripe/stripe-js';
import { functions } from '../firebase';
import { ONLINE_PAYMENTS, STRIPE_PUBLISHABLE_KEY } from '../config/payments';

/**
 * Primpy card payments (Stripe test mode, functions/index.js PAYMENTS block). The browser never
 * sends an amount: the server prices the booking from the venue's treatments.
 */

let stripePromise: Promise<Stripe | null> | null = null;
/** Stripe.js, loaded only when payments are switched on and actually needed. */
export function getStripe(): Promise<Stripe | null> {
  if (!ONLINE_PAYMENTS) return Promise.resolve(null);
  if (!stripePromise) stripePromise = import('@stripe/stripe-js').then((m) => m.loadStripe(STRIPE_PUBLISHABLE_KEY));
  return stripePromise;
}

export interface StartPaymentInput {
  venueId: string;
  treatmentIds: string[];
  date: string;
  time: string;
  notes?: string;
  method: 'deposit' | 'full';
  attemptId: string;
  paymentMethodId?: string;
  saveCard?: boolean;
}
export interface StartedPayment {
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  price: number;
}

const startFn = httpsCallable<StartPaymentInput, StartedPayment>(functions, 'primpy_startBookingPayment');
const completeFn = httpsCallable<{ paymentIntentId: string }, { id: string }>(functions, 'primpy_completeBookingPayment');
const cancelFn = httpsCallable<{ appointmentId: string }, { refunded: number; reason: string }>(functions, 'primpy_cancelBooking');
const cardsFn = httpsCallable<{ action: 'list' | 'setup' | 'remove'; paymentMethodId?: string }, { cards?: SavedCard[]; clientSecret?: string; removed?: boolean }>(
  functions,
  'primpy_savedCards',
);
const connectFn = httpsCallable<{ action: 'status' | 'setup' | 'dashboard' }, PrimpyPayoutAccount & { url?: string }>(functions, 'primpy_venueStripeConnect');

/** A fresh id per checkout attempt: retries of the same attempt reuse one PaymentIntent. */
export const newAttemptId = (): string =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

export const startBookingPayment = async (input: StartPaymentInput) => (await startFn(input)).data;
export const completeBookingPayment = async (paymentIntentId: string) => (await completeFn({ paymentIntentId })).data.id;
/** Cancel through the server so a paid booking is refunded by the venue's cancellation policy. */
export const cancelPaidBooking = async (appointmentId: string) => (await cancelFn({ appointmentId })).data;

export interface SavedCard {
  id: string;
  brand: string;
  last4: string;
  exp: string;
}
export const listCards = async (): Promise<SavedCard[]> => (await cardsFn({ action: 'list' })).data.cards ?? [];
export const cardSetupSecret = async (): Promise<string> => (await cardsFn({ action: 'setup' })).data.clientSecret ?? '';
export const removeCard = async (paymentMethodId: string) => void (await cardsFn({ action: 'remove', paymentMethodId }));

export interface PrimpyPayoutAccount {
  connected: boolean;
  detailsSubmitted: boolean;
  payoutsEnabled: boolean;
  transfersActive: boolean;
  owed: number;
  paidOut: number;
}
export const primpyPayoutStatus = async (): Promise<PrimpyPayoutAccount> => (await connectFn({ action: 'status' })).data;
export const primpyPayoutLink = async (action: 'setup' | 'dashboard'): Promise<string> => (await connectFn({ action })).data.url ?? '';

/** Pay-now / pay-later split for the summary. Mirrors amountDue() in functions/payments.js. */
export function dueNow(method: 'venue' | 'deposit' | 'full', total: number, deposit?: number): number {
  const pence = Math.round(total * 100);
  if (method === 'full') return pence / 100;
  if (method === 'deposit' && deposit && deposit > 0 && deposit < 1) return Math.round(pence * deposit) / 100;
  return 0;
}
