/**
 * Venue supply (SUPPLY agent): "tell us your favourite salon" suggestions for cities we don't
 * cover yet, and "claim your listing" requests for venues imported by the listing API.
 * Rules: firestore.rules (venue_suggestions / venue_claim_requests). Functions: functions/venueClaims.js.
 */
import { addDoc, collection, getDocs, limit, orderBy, query, serverTimestamp } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, authReady, db, functions } from '../firebase';
import { invalidateVenuesCache } from './venues';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = (s: string) => s.length <= 254 && EMAIL_RE.test(s);

const uidField = () => (auth.currentUser ? { uid: auth.currentUser.uid } : {});
const opt = (k: string, v: string) => (v.trim() ? { [k]: v.trim() } : {});

export interface SuggestionInput {
  citySlug: string;
  venueName: string;
  area?: string;
  link?: string;
  email?: string;
  note?: string;
}

/** Create-only: nobody can read these back from the browser. */
export async function suggestVenue(s: SuggestionInput): Promise<void> {
  await authReady();
  await addDoc(collection(db, 'venue_suggestions'), {
    citySlug: s.citySlug,
    venueName: s.venueName.trim().slice(0, 120),
    ...opt('area', (s.area ?? '').slice(0, 100)),
    ...opt('link', (s.link ?? '').slice(0, 300)),
    ...opt('email', s.email ?? ''),
    ...opt('note', (s.note ?? '').slice(0, 500)),
    ...uidField(),
    source: 'primpy-web',
    createdAt: serverTimestamp(),
  });
}

export type ClaimRole = 'owner' | 'manager' | 'staff';

export interface ClaimRequestInput {
  venueId: string;
  venueName: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone?: string;
  role: ClaimRole;
  message?: string;
}

export async function requestClaim(c: ClaimRequestInput): Promise<void> {
  await authReady();
  await addDoc(collection(db, 'venue_claim_requests'), {
    venueId: c.venueId,
    venueName: c.venueName.slice(0, 200),
    claimantName: c.claimantName.trim().slice(0, 120),
    claimantEmail: c.claimantEmail.trim().toLowerCase(),
    ...opt('claimantPhone', (c.claimantPhone ?? '').slice(0, 40)),
    role: c.role,
    ...opt('message', (c.message ?? '').slice(0, 1000)),
    ...uidField(),
    status: 'pending',
    createdAt: serverTimestamp(),
  });
}

/* ---------- Admin review ---------- */

export interface ClaimRequest {
  id: string;
  venueId: string;
  venueName: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone?: string;
  role: ClaimRole;
  message?: string;
  status: 'pending' | 'approved' | 'rejected' | 'claimed';
  createdAt: string;
  linkExpiresAt?: string;
}

const iso = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && 'toDate' in v && typeof (v as { toDate: unknown }).toDate === 'function') {
    return (v as { toDate: () => Date }).toDate().toISOString();
  }
  return '';
};

/** Admins only (rules). Newest first. */
export async function listClaimRequests(): Promise<ClaimRequest[]> {
  await authReady();
  const snap = await getDocs(query(collection(db, 'venue_claim_requests'), orderBy('createdAt', 'desc'), limit(200)));
  return snap.docs.map((d) => {
    const x = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      venueId: String(x.venueId ?? ''),
      venueName: String(x.venueName ?? ''),
      claimantName: String(x.claimantName ?? ''),
      claimantEmail: String(x.claimantEmail ?? ''),
      claimantPhone: typeof x.claimantPhone === 'string' ? x.claimantPhone : undefined,
      role: (x.role as ClaimRole) ?? 'owner',
      message: typeof x.message === 'string' ? x.message : undefined,
      status: (x.status as ClaimRequest['status']) ?? 'pending',
      createdAt: iso(x.createdAt),
      linkExpiresAt: typeof x.linkExpiresAt === 'string' ? x.linkExpiresAt : undefined,
    };
  });
}

const reviewClaimFn = httpsCallable<
  { requestId: string; decision: 'approve' | 'reject'; note?: string },
  { status: 'approved' | 'rejected'; claimUrl?: string; expiresAt?: string; emailed?: boolean }
>(functions, 'primpy_reviewVenueClaim');

export async function reviewClaim(requestId: string, decision: 'approve' | 'reject', note = '') {
  await authReady();
  const { data } = await reviewClaimFn({ requestId, decision, note });
  return data;
}

const claimListedVenueFn = httpsCallable<{ venueId: string; token: string }, { venueId: string; shopName: string; already: boolean }>(
  functions,
  'primpy_claimListedVenue',
);

/** Move an approved imported listing onto the signed-in account. */
export async function claimListedVenue(venueId: string, token: string) {
  await authReady();
  const { data } = await claimListedVenueFn({ venueId, token });
  invalidateVenuesCache();
  return data;
}
