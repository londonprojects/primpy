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

export type ClaimEmailStatus =
  | 'accepted'
  | 'delivered'
  | 'bounced'
  | 'complained'
  | 'delivery_delayed'
  | 'failed'
  | 'skipped';

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Generate a human-readable support reference like `CLM-7K9P2M4X`. */
export function generateSupportRef(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = 'CLM-';
  for (let i = 0; i < 8; i++) out += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
  return out;
}

/** Map any client error to a safe allowlisted code (never includes PII or raw messages). */
export function toSafeClientErrorCode(err: unknown): string {
  const raw =
    typeof (err as { code?: unknown })?.code === 'string'
      ? String((err as { code: string }).code)
      : err instanceof Error
        ? err.name
        : '';
  const norm = raw.trim().toLowerCase().replace(/^firestore\//, '').replace(/^functions\//, '').replace(/^auth\//, '');
  if (norm.includes('permission')) return 'PERMISSION_DENIED';
  if (norm.includes('unauthenticated')) return 'UNAUTHENTICATED';
  if (norm.includes('unavailable') || norm.includes('offline')) return 'UNAVAILABLE';
  if (norm.includes('deadline') || norm.includes('timeout')) return 'DEADLINE_EXCEEDED';
  if (norm.includes('invalid')) return 'INVALID_ARGUMENT';
  if (norm.includes('precondition')) return 'FAILED_PRECONDITION';
  if (norm.includes('exhausted') || norm.includes('quota')) return 'RESOURCE_EXHAUSTED';
  if (norm.includes('network') || norm.includes('fetch') || norm.includes('typeerror')) return 'NETWORK_ERROR';
  return 'UNKNOWN_ERROR';
}

export class ClaimSubmitError extends Error {
  readonly supportRef: string;
  readonly errorCode: string;
  constructor(supportRef: string, errorCode: string) {
    super('We couldn’t send your request. Please try again.');
    this.name = 'ClaimSubmitError';
    this.supportRef = supportRef;
    this.errorCode = errorCode;
  }
}

const recordClaimSubmitFailureFn = httpsCallable<
  { supportRef: string; venueId: string; errorCode: string },
  { recorded: boolean; supportRef: string; errorCode: string }
>(functions, 'primpy_recordClaimSubmitFailure');

export interface ClaimRequestInput {
  venueId: string;
  venueName: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone?: string;
  role: ClaimRole;
  message?: string;
  supportRef?: string;
}

/**
 * Submit a claim request with a support reference. If saving the request fails,
 * records a safe error code server-side (no PII) tied to the same supportRef.
 */
export async function requestClaim(c: ClaimRequestInput): Promise<{ requestId: string; supportRef: string }> {
  const supportRef = c.supportRef || generateSupportRef();
  try {
    await authReady();
    const ref = await addDoc(collection(db, 'venue_claim_requests'), {
      venueId: c.venueId,
      venueName: c.venueName.slice(0, 200),
      claimantName: c.claimantName.trim().slice(0, 120),
      claimantEmail: c.claimantEmail.trim().toLowerCase(),
      ...opt('claimantPhone', (c.claimantPhone ?? '').slice(0, 40)),
      role: c.role,
      ...opt('message', (c.message ?? '').slice(0, 1000)),
      ...uidField(),
      supportRef,
      status: 'pending',
      createdAt: serverTimestamp(),
    });
    return { requestId: ref.id, supportRef };
  } catch (err) {
    const errorCode = toSafeClientErrorCode(err);
    await recordClaimSubmitFailureFn({ supportRef, venueId: c.venueId, errorCode }).catch(() => undefined);
    throw new ClaimSubmitError(supportRef, errorCode);
  }
}

/* ---------- Admin review ---------- */

export interface ClaimRequest {
  id: string;
  supportRef?: string;
  venueId: string;
  venueName: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone?: string;
  role: ClaimRole;
  message?: string;
  status: 'pending' | 'approved' | 'rejected' | 'claimed' | 'revoked';
  /** Approved without a person: verified email on the venue's own website domain. */
  autoApproved?: boolean;
  /** Why an auto-approval was or wasn't made (e.g. domain_mismatch, free_or_platform_email). */
  autoReason?: string;
  createdAt: string;
  linkExpiresAt?: string;
  reviewedBy?: string;
  emailStatus?: ClaimEmailStatus;
  emailErrorCode?: string;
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
      supportRef: typeof x.supportRef === 'string' ? x.supportRef : undefined,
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
      reviewedBy: typeof x.reviewedBy === 'string' ? x.reviewedBy : undefined,
      emailStatus: typeof x.emailStatus === 'string' ? (x.emailStatus as ClaimEmailStatus) : undefined,
      emailErrorCode: typeof x.emailErrorCode === 'string' ? x.emailErrorCode : undefined,
      autoApproved: x.autoApproved === true,
      autoReason:
        x.autoApproval && typeof x.autoApproval === 'object' && typeof (x.autoApproval as { reason?: unknown }).reason === 'string'
          ? String((x.autoApproval as { reason: string }).reason)
          : undefined,
    };
  });
}

const reviewClaimFn = httpsCallable<
  { requestId: string; decision: 'approve' | 'reject'; note?: string },
  {
    status: 'approved' | 'rejected';
    supportRef?: string;
    claimUrl?: string;
    expiresAt?: string;
    emailed?: boolean;
    emailStatus?: ClaimEmailStatus;
  }
>(functions, 'primpy_reviewVenueClaim');

export async function reviewClaim(requestId: string, decision: 'approve' | 'reject', note = '') {
  await authReady();
  const { data } = await reviewClaimFn({ requestId, decision, note });
  return data;
}

const revokeClaimFn = httpsCallable<{ requestId: string }, { revoked: boolean; status: 'revoked' }>(functions, 'primpy_revokeVenueClaim');

/** Admins: revoke an approved or completed claim; the listing becomes claimable again. */
export async function revokeClaim(requestId: string) {
  await authReady();
  const { data } = await revokeClaimFn({ requestId });
  invalidateVenuesCache();
  return data;
}

const claimListedVenueFn = httpsCallable<
  { venueId: string; token: string },
  { venueId: string; shopName: string; already: boolean; supportRef?: string | null }
>(functions, 'primpy_claimListedVenue');

/** Move an approved imported listing onto the signed-in account. */
export async function claimListedVenue(venueId: string, token: string) {
  await authReady();
  const { data } = await claimListedVenueFn({ venueId, token });
  invalidateVenuesCache();
  return data;
}
