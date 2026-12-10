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

const syncSpotSlotsFn = httpsCallable<
  { businessId: string; serviceIds?: string[] },
  { businessId: string; results: { serviceId: string; ok: boolean; spotExperienceId?: string | null; code?: string; error?: string }[] }
>(functions, 'primpy_syncServiceToSpotSlots');

/** Sync one or all services of a business to Spot Slots via Cloud Function. */
export async function syncServicesToSpotSlots(businessId: string, serviceIds?: string[]) {
  const { data } = await syncSpotSlotsFn({ businessId, serviceIds });
  return data;
}

/**
 * Persist treatments as `barberServices` and trigger Spot Slots sync (best-effort).
 * Preserves any existing `spotExperienceId` so editing doesn't lose sync links.
 */
export async function saveTreatments(uid: string, treatments: TreatmentDraft[]): Promise<void> {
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
    }));
  await setDoc(doc(db, 'users', uid), { barberServices }, { merge: true });
  // Best-effort sync to Spot Slots; surfaces warnings if function isn't deployed or payouts aren't ready.
  await syncServicesToSpotSlots(uid).catch((err) => {
    console.warn('Spot Slots service sync skipped/failed:', err);
  });
}

export function emptyTreatment(): TreatmentDraft {
  return { id: `svc-${Date.now()}`, name: '', duration: 30, price: 0, category: '', description: '', spotExperienceId: null };
}
