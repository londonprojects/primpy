import { doc, getDoc, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { authReady, db, functions } from '../firebase';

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
