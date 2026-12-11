/**
 * Primpy Rewards + Refer a friend (agent LOYALTY).
 * Everything here is read-only for the browser: points and credit are awarded by Cloud
 * Functions (functions/loyalty.js) into `loyalty_ledger` and the `loyalty_accounts/{uid}` summary.
 */
import { doc, getDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import { readLocal, removeLocal, writeLocal } from './localStore';

export interface LoyaltyActivity {
  id: string;
  type: 'earn' | 'reverse' | 'referral' | 'redeem';
  label: string;
  createdAt: string;
  points?: number;
  creditPence?: number;
}

export interface LoyaltyAccount {
  points: number;
  lifetimePoints: number;
  creditPence: number;
  referralCode: string | null;
  referralCount: number;
  referralRewardedCount: number;
  recent: LoyaltyActivity[];
}

export interface ReferralInfo {
  code: string;
  referralCount: number;
  referralRewardedCount: number;
  creditPence: number;
  rewardPence: number;
}

const EMPTY: LoyaltyAccount = {
  points: 0,
  lifetimePoints: 0,
  creditPence: 0,
  referralCode: null,
  referralCount: 0,
  referralRewardedCount: 0,
  recent: [],
};

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The signed-in user's summary. A missing doc just means nothing earned yet. */
export async function fetchLoyaltyAccount(uid: string): Promise<LoyaltyAccount> {
  const snap = await getDoc(doc(db, 'loyalty_accounts', uid));
  if (!snap.exists()) return EMPTY;
  const d = snap.data();
  return {
    points: n(d.points),
    lifetimePoints: n(d.lifetimePoints),
    creditPence: n(d.creditPence),
    referralCode: typeof d.referralCode === 'string' ? d.referralCode : null,
    referralCount: n(d.referralCount),
    referralRewardedCount: n(d.referralRewardedCount),
    recent: Array.isArray(d.recent) ? (d.recent as LoyaltyActivity[]) : [],
  };
}

const myReferralFn = httpsCallable<void, ReferralInfo>(functions, 'primpy_myReferral');
const claimReferralFn = httpsCallable<{ code: string }, { ok: boolean; creditPence: number }>(functions, 'primpy_claimReferral');

/** The user's referral code (the server creates it on first call). */
export async function fetchMyReferral(): Promise<ReferralInfo> {
  const res = await myReferralFn();
  return res.data;
}

export const referralLink = (code: string) => `${window.location.origin}/?ref=${encodeURIComponent(code)}`;

/* ---------- ?ref=CODE survives the sign-up flow in localStorage ---------- */

const PENDING_KEY = 'pendingReferral';
const PENDING_MAX_AGE = 30 * 86400000;
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;

export function rememberReferral(raw: string | null): void {
  const code = (raw ?? '').trim().toUpperCase();
  if (CODE_RE.test(code)) writeLocal(PENDING_KEY, { code, at: Date.now() });
}

export function pendingReferral(): string | null {
  const p = readLocal<{ code?: string; at?: number } | null>(PENDING_KEY, null);
  if (!p?.code || !p.at || Date.now() - p.at > PENDING_MAX_AGE) return null;
  return p.code;
}

/**
 * Claim the remembered code for the signed-in user. Clears it once the server has answered for
 * good (accepted or refused); keeps it when the function is unreachable so a later visit retries.
 */
export async function claimPendingReferral(): Promise<'claimed' | 'refused' | 'none' | 'retry'> {
  const code = pendingReferral();
  if (!code) return 'none';
  try {
    await claimReferralFn({ code });
    removeLocal(PENDING_KEY);
    writeLocal('referralClaimed', true);
    return 'claimed';
  } catch (e) {
    const codeStr = (e as { code?: string })?.code ?? '';
    if (/failed-precondition|invalid-argument|already-exists/.test(codeStr)) {
      removeLocal(PENDING_KEY);
      return 'refused';
    }
    return 'retry';
  }
}

/* ---------- Redemption ---------- */

/**
 * Turn points into a voucher. The ONLY entry point for redemption in the web app.
 * TODO(spotslots-voucher): call `primpy_redeemReward` (functions/loyalty.js redeemReward) once
 * Spot Slots can issue vouchers; until then the Redeem buttons are disabled ("Coming soon").
 */
export async function redeemReward(_rewardId: string): Promise<never> {
  throw new Error('Redeeming rewards isn’t available yet.');
}
export const REDEMPTION_AVAILABLE = false;
