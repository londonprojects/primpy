/**
 * The checklist a salon sees after claiming an outreach preview: check details, add a photo,
 * confirm prices, publish. Same rules as publishChecklist() in functions/outreachPreviews.js,
 * which primpy_publishVenue enforces (publishChecklist.test.mjs checks they agree).
 */
export type ChecklistStep = 'details' | 'photo' | 'prices';

export interface PublishChecklist {
  steps: Record<ChecklistStep, boolean>;
  published: boolean;
  canPublish: boolean;
  missing: ChecklistStep[];
  pricedTreatments: boolean;
}

type Doc = Record<string, unknown>;

const filled = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function publishChecklist(d: Doc | null | undefined): PublishChecklist {
  const doc = d ?? {};
  const services = (Array.isArray(doc.barberServices) ? doc.barberServices : []).filter(
    (s): s is Doc => !!s && typeof s === 'object' && filled((s as Doc).name),
  );
  const priced = services.length > 0 && services.every((s) => Number(s.price) > 0 && Number(s.duration) > 0);
  const steps: Record<ChecklistStep, boolean> = {
    details: filled(doc.shopName) && filled(doc.barberAddressLine1) && !!doc.detailsConfirmedAt,
    photo: filled(doc.barberLogoDataUrl) || filled(doc.logoUrl) || (Array.isArray(doc.photos) && doc.photos.some(filled)),
    prices: priced && !!doc.pricesConfirmedAt,
  };
  const published = doc.publishState === 'published' || (doc.listingStatus !== 'unlisted' && doc.publishState !== 'draft');
  const missing = (Object.keys(steps) as ChecklistStep[]).filter((k) => !steps[k]);
  return { steps, published, canPublish: missing.length === 0, missing, pricedTreatments: priced };
}

/** Treatments that still need a price or a duration (never filled in for the owner). */
export function unpricedTreatments(d: Doc | null | undefined): string[] {
  const list = Array.isArray(d?.barberServices) ? (d!.barberServices as unknown[]) : [];
  return list
    .filter((s): s is Doc => !!s && typeof s === 'object' && filled((s as Doc).name))
    .filter((s) => !(Number(s.price) > 0 && Number(s.duration) > 0))
    .map((s) => String(s.name));
}
