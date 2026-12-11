import { doc, getDoc, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { authReady, db, functions } from '../firebase';
import { invalidateVenuesCache, mapVenue } from './venues';
import type { Venue } from '../types';
import { DAY_KEYS, type CustomerProfile, type OpeningHours, type TimeOff } from './businessStats';

export interface VenueProfileForm {
  shopName: string;
  bio: string;
  phone: string;
  addressLine1: string;
  city: string;
  region: string;
}

/** Editable treatment used in the business UI (numbers, not formatted strings). */
export interface TreatmentDraft {
  id: string;
  name: string;
  duration: number;
  price: number;
  /** Primpy category id used for grouping on the venue page. */
  category: string;
  description: string;
  /** Spot Slots Experience ID (null until synced). */
  spotExperienceId?: string | null;
  /** Whether Spot Slots has booking switched on for it (set by the sync). */
  spotBookingEnabled?: boolean;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
function parseNum(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** Load the signed-in venue's own profile for editing. */
export async function fetchVenueProfile(
  uid: string,
): Promise<{ profile: VenueProfileForm; treatments: TreatmentDraft[] }> {
  await authReady();
  const snap = await getDoc(doc(db, 'users', uid));
  const d = (snap.exists() ? snap.data() : {}) as Record<string, unknown>;
  const rawServices = Array.isArray(d.barberServices) ? d.barberServices : [];
  const treatments: TreatmentDraft[] = rawServices.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    return {
      id: str(o.id) || `svc-${i}`,
      name: str(o.name),
      duration: parseNum(o.duration),
      price: parseNum(o.price),
      category: str(o.category),
      description: str(o.description),
      spotExperienceId: str(o.spotExperienceId) || null,
      ...(typeof o.spotBookingEnabled === 'boolean' ? { spotBookingEnabled: o.spotBookingEnabled } : {}),
    };
  });
  return {
    profile: {
      shopName: str(d.shopName) || str(d.displayName),
      bio: str(d.bio),
      phone: str(d.phone) || str(d.barberPhone),
      addressLine1: str(d.barberAddressLine1),
      city: str(d.barberAddressCity),
      region: str(d.barberAddressRegion),
    },
    treatments,
  };
}

export async function saveVenueProfile(uid: string, form: VenueProfileForm): Promise<void> {
  await setDoc(
    doc(db, 'users', uid),
    {
      shopName: form.shopName.trim(),
      bio: form.bio.trim(),
      phone: form.phone.trim(),
      barberAddressLine1: form.addressLine1.trim(),
      barberAddressCity: form.city.trim(),
      barberAddressRegion: form.region.trim(),
    },
    { merge: true },
  );
  invalidateVenuesCache();
}

/** Outcome of syncing one treatment to Spot Slots. */
export interface SpotSyncResult {
  serviceId: string;
  ok: boolean;
  spotExperienceId?: string | null;
  /** Whether customers can book it on Spot Slots (false = saved there as a draft). */
  bookingEnabled?: boolean;
  code?: string;
  error?: string;
}

/** What happened to the Spot Slots sync after a save. */
export interface SpotSyncOutcome {
  /** Per-treatment results, or null if the sync couldn't run at all. */
  results: SpotSyncResult[] | null;
  /** Why the sync couldn't run (network, not signed in, …), if it didn't. */
  error: string | null;
}

const syncSpotSlotsFn = httpsCallable<
  { businessId: string; serviceIds?: string[] },
  { businessId: string; results: SpotSyncResult[] }
>(functions, 'primpy_syncServiceToSpotSlots');

/** Sync one or all services of a business to Spot Slots via Cloud Function. */
export async function syncServicesToSpotSlots(businessId: string, serviceIds?: string[]) {
  const { data } = await syncSpotSlotsFn({ businessId, serviceIds });
  return data;
}

/**
 * Persist treatments as `barberServices`, then sync them to Spot Slots.
 * Preserves any existing `spotExperienceId` so editing doesn't lose sync links.
 * The save itself throws on failure; the sync never does — its outcome is returned
 * so the page can show which treatments made it to Spot Slots and why others didn't.
 */
export async function saveTreatments(uid: string, treatments: TreatmentDraft[]): Promise<SpotSyncOutcome> {
  const barberServices = treatments
    .filter((t) => t.name.trim())
    .map((t) => ({
      id: t.id,
      name: t.name.trim(),
      duration: `${Math.max(0, Math.round(t.duration))} min`,
      price: `£${Math.max(0, Math.round(t.price))}`,
      category: t.category || '',
      description: t.description.trim(),
      ...(t.spotExperienceId ? { spotExperienceId: t.spotExperienceId } : {}),
      ...(t.spotExperienceId && typeof t.spotBookingEnabled === 'boolean' ? { spotBookingEnabled: t.spotBookingEnabled } : {}),
    }));
  await setDoc(doc(db, 'users', uid), { barberServices }, { merge: true });
  invalidateVenuesCache();
  try {
    const { results } = await syncServicesToSpotSlots(uid);
    for (const r of results) if (!r.ok) console.warn(`Spot Slots sync failed for ${r.serviceId}: ${r.code} ${r.error}`);
    return { results, error: null };
  } catch (err) {
    console.warn('Spot Slots service sync failed:', err);
    return { results: null, error: err instanceof Error ? err.message : 'Could not reach Spot Slots.' };
  }
}

export function emptyTreatment(): TreatmentDraft {
  return { id: `svc-${Date.now()}`, name: '', duration: 30, price: 0, category: '', description: '', spotExperienceId: null };
}

/* ---------- Payouts: Spot Slots pays the venue its share of card bookings ---------- */

/** The venue's payouts as Spot Slots reports them (see functions/spotSlotsSync.js venuePayoutView). */
export interface VenuePayout {
  testMode: boolean;
  /** Has a Stripe account (setup started). */
  connected: boolean;
  /** Stripe can receive payouts now. */
  ready: boolean;
  detailsSubmitted: boolean;
  requirementsDue: number;
  /** The venue's % of each booking after fees. */
  sharePercent: number;
  currency: string;
  /** Appointments that have taken place, waiting for the next payout. */
  readyCents: number;
  readyCount: number;
  /** Appointments still to happen. */
  upcomingCents: number;
  upcomingCount: number;
  waitingCents: number;
  paidCents: number;
  lastPaidAt: string | null;
}

const venuePayoutsFn = httpsCallable<
  { action: 'status' | 'setup' | 'dashboard'; businessId?: string },
  { payout?: VenuePayout | null; url?: string | null; testMode?: boolean }
>(functions, 'primpy_venuePayouts');

/** The venue's payout status, or null if it hasn't been set up on Spot Slots yet. */
export async function fetchVenuePayout(): Promise<VenuePayout | null> {
  await authReady();
  const { data } = await venuePayoutsFn({ action: 'status' });
  return data.payout ?? null;
}

/** A link to Stripe's payout setup (or back to the Payouts page at once in test mode). */
export async function startVenuePayoutSetup(): Promise<{ url: string; testMode: boolean }> {
  await authReady();
  const { data } = await venuePayoutsFn({ action: 'setup' });
  if (!data.url) throw new Error('Could not open Stripe payout setup.');
  return { url: data.url, testMode: data.testMode === true };
}

/** A one-time link to the venue's Stripe dashboard (null in test mode). */
export async function openVenuePayoutDashboard(): Promise<string | null> {
  await authReady();
  const { data } = await venuePayoutsFn({ action: 'dashboard' });
  return data.url ?? null;
}

/** Pure: "£72.25". */
export function formatMoney(cents: number, currency = 'gbp'): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

/** Pure: where the venue's payout setup stands, in words. */
export function payoutSetupState(p: VenuePayout | null): { tone: 'on' | 'draft' | 'none'; text: string; action: string | null } {
  if (p?.ready) return { tone: 'on', text: 'Ready to receive payouts', action: null };
  if (p?.connected) {
    const due = p.requirementsDue > 0 ? ` Stripe needs ${p.requirementsDue} more detail${p.requirementsDue === 1 ? '' : 's'}.` : '';
    return { tone: 'draft', text: `Stripe setup isn’t finished.${due}`, action: 'Finish Stripe setup' };
  }
  return { tone: 'none', text: 'Not set up yet. Customers can still pay by card; your share waits for you until you set up payouts.', action: 'Set up Stripe payouts' };
}

/* ---------- Private Preview & One-Click Claim ---------- */

export type VenuePreviewResult =
  | { ok: true; venue: Venue; expiresAt: number | null }
  | { ok: false; reason: 'not-found' | 'invalid-token' | 'expired' | 'already-claimed'; message: string; claimedVenueId?: string | null };

const getVenuePreviewFn = httpsCallable<
  { venueId: string; token: string },
  | { ok: true; venueId: string; venue: Record<string, unknown>; expiresAt: number | null }
  | { ok: false; reason: 'not-found' | 'invalid-token' | 'expired' | 'already-claimed'; message: string; claimedVenueId?: string | null }
>(functions, 'primpy_getVenuePreview');

const claimVenuePreviewFn = httpsCallable<
  { venueId: string; token: string },
  { venueId: string; shopName: string; already: boolean }
>(functions, 'primpy_claimVenuePreview');

/** Load a private venue preview by id + signed token (no login required). */
export async function fetchVenuePreview(venueId: string, token: string): Promise<VenuePreviewResult> {
  await authReady();
  const { data } = await getVenuePreviewFn({ venueId, token });
  if (!data.ok) return data;
  return { ok: true, venue: mapVenue(data.venueId, data.venue), expiresAt: data.expiresAt };
}

/** Claim a private venue preview for the currently signed-in account. */
export async function claimVenuePreview(venueId: string, token: string) {
  await authReady();
  const { data } = await claimVenuePreviewFn({ venueId, token });
  invalidateVenuesCache();
  return data;
}

/* ---------- Venue tools (VENUETOOLS): hours, time off, client names ---------- */

/** The venue's opening hours and time off (both on its own `users` doc). */
export async function fetchVenueSchedule(uid: string): Promise<{ openingHours: OpeningHours; timeOff: TimeOff[] }> {
  await authReady();
  const snap = await getDoc(doc(db, 'users', uid));
  const d = (snap.exists() ? snap.data() : {}) as Record<string, unknown>;
  const raw = d.openingHours && typeof d.openingHours === 'object' && !Array.isArray(d.openingHours) ? (d.openingHours as Record<string, unknown>) : {};
  const openingHours: OpeningHours = {};
  for (const k of DAY_KEYS) if (typeof raw[k] === 'string') openingHours[k] = raw[k] as string;
  const timeOff: TimeOff[] = (Array.isArray(d.timeOff) ? d.timeOff : [])
    .map((t) => (t ?? {}) as Record<string, unknown>)
    .filter((t) => typeof t.start === 'string' && typeof t.end === 'string')
    .map((t) => ({ start: t.start as string, end: t.end as string, reason: str(t.reason) || undefined }));
  return { openingHours, timeOff };
}

/** Save all seven days ('HH:MM-HH:MM' or 'closed'). The time picker and booking functions respect them. */
export async function saveOpeningHours(uid: string, hours: OpeningHours): Promise<void> {
  await setDoc(doc(db, 'users', uid), { openingHours: hours }, { merge: true });
  invalidateVenuesCache();
}

/** Replace the time-off list. Reasons are visible to signed-in users (venue docs are readable), so keep them short. */
export async function saveTimeOff(uid: string, timeOff: TimeOff[]): Promise<void> {
  const clean = timeOff
    .filter((t) => t.start < t.end)
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, 200)
    .map((t) => ({ start: t.start, end: t.end, reason: (t.reason ?? '').trim().slice(0, 60) }));
  await setDoc(doc(db, 'users', uid), { timeOff: clean }, { merge: true });
}

/** Names and contact details for the venue's customers (any signed-in user may read `users` docs). */
export async function fetchCustomerProfiles(ids: string[]): Promise<Map<string, CustomerProfile>> {
  await authReady();
  const out = new Map<string, CustomerProfile>();
  const unique = [...new Set(ids.filter((id) => id && !id.includes('/')))].slice(0, 500);
  for (let i = 0; i < unique.length; i += 25) {
    const chunk = unique.slice(i, i + 25);
    const snaps = await Promise.all(chunk.map((id) => getDoc(doc(db, 'users', id)).catch(() => null)));
    snaps.forEach((snap, j) => {
      if (!snap?.exists()) return;
      const d = snap.data() as Record<string, unknown>;
      const email = str(d.email);
      out.set(chunk[j], {
        name: str(d.displayName) || str(d.name) || (email ? email.split('@')[0] : '') || 'Customer',
        email: email || undefined,
        phone: str(d.phone) || str(d.phoneNumber) || undefined,
      });
    });
  }
  return out;
}
