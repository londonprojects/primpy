/**
 * Outreach previews (functions/outreachPreviews.js): the private preview a salon gets by email,
 * its one-click claim, "remove this preview", the post-claim checklist and Publish, and the
 * admin CSV import.
 */
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, authReady, db, functions } from '../firebase';
import { invalidateVenuesCache } from './venues';

export interface OutreachTreatment {
  id: string;
  name: string;
  /** null = the salon's website didn't state it. */
  price: number | null;
  duration: number | null;
  description?: string;
}

export interface OutreachVenue {
  name: string;
  website: string;
  area: string;
  addressLine1: string;
  city: string;
  region: string;
  postcode: string;
  phone: string;
  openingHours: Record<string, string> | null;
  treatments: OutreachTreatment[];
}

export type OutreachPreviewResult =
  | { ok: true; id: string; venue: OutreachVenue; expiresAt: string; emailHint: string }
  | {
      ok: false;
      reason: 'not-found' | 'invalid-token' | 'expired' | 'already-claimed';
      message: string;
      liveVenueId?: string;
    };

const getFn = httpsCallable<{ id: string; token: string }, OutreachPreviewResult>(functions, 'primpy_getOutreachPreview');
const claimFn = httpsCallable<{ id: string; token: string }, { venueId: string; shopName: string; already: boolean }>(
  functions,
  'primpy_claimOutreachPreview',
);
const removeFn = httpsCallable<{ id: string; token: string }, { removed: boolean }>(functions, 'primpy_removeOutreachPreview');
const publishFn = httpsCallable<Record<string, never>, { published: boolean; already: boolean }>(functions, 'primpy_publishVenue');

export interface OutreachImportRow {
  name: string;
  email: string;
  preview_link: string;
  status: string;
}
const importFn = httpsCallable<
  { csv: string; apply: boolean; prefill: boolean },
  { batchId: string | null; apply: boolean; counts: Record<string, number>; results: OutreachImportRow[]; csv: string }
>(functions, 'primpy_importOutreachPreviews', { timeout: 540_000 });

/** Outreach preview ids look like `op_` + 24 hex characters (never a Firestore auto-id). */
export const isOutreachPreviewId = (id: string) => /^op_[0-9a-f]{24}$/.test(id);

export async function fetchOutreachPreview(id: string, token: string): Promise<OutreachPreviewResult> {
  await authReady();
  return (await getFn({ id, token })).data;
}

export async function claimOutreachPreview(id: string, token: string) {
  await authReady();
  const { data } = await claimFn({ id, token });
  invalidateVenuesCache();
  return data;
}

export async function removeOutreachPreview(id: string, token: string) {
  await authReady();
  return (await removeFn({ id, token })).data;
}

/** Publish the signed-in owner's venue. Refreshes the ID token first so a just-verified email counts. */
export async function publishVenue() {
  await authReady();
  await auth.currentUser?.reload().catch(() => undefined);
  await auth.currentUser?.getIdToken(true).catch(() => undefined);
  const { data } = await publishFn({});
  invalidateVenuesCache();
  return data;
}

export async function importOutreachPreviews(csv: string, apply: boolean, prefill: boolean) {
  await authReady();
  return (await importFn({ csv, apply, prefill })).data;
}

/** The owner's own venue doc, for the checklist. */
export async function fetchOwnVenueDoc(uid: string): Promise<Record<string, unknown> | null> {
  await authReady();
  const snap = await getDoc(doc(db, 'users', uid));
  return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
}

/** Owner ticks a checklist step / sets their photo on their own doc (owner-writable). */
export async function updateOwnVenue(uid: string, patch: Record<string, unknown>) {
  await setDoc(doc(db, 'users', uid), { ...patch, updatedAt: new Date().toISOString() }, { merge: true });
  invalidateVenuesCache();
}
