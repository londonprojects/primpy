/**
 * Reviews on the SHARED `reviews` collection (Snip's venue dashboard reads it by `barberId`).
 *
 * Doc shape (Primpy writes): { barberId, customerId, userId, appointmentId, rating (int 1–5), text,
 * aspects { clean, value, punct } (0–5, 0 = not rated), treatment, authorName, barberName,
 * createdAt (server time), source: 'primpy-web' } and later a venue `reply` { text, at }.
 * The doc id IS the booking id, so there is one review per booking and the rules can check the
 * booking belongs to the author and has happened ("Verified booking"). Older Snip reviews use
 * auto ids and may store `comment` / `customerName` instead; they're read too.
 *
 * `barberAverageRating` / `barberReviewCount` on the venue doc are kept up to date by the
 * `primpy_onReviewWritten` Cloud Function (functions/reviews.js), never by the browser.
 */
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { Review } from '../types';

const COLLECTION = 'reviews';
/** Cap on reviews loaded for one venue (sorted client-side, so no composite index is needed). */
const MAX_VENUE_REVIEWS = 500;
export const REVIEW_TEXT_MAX = 2000;
export const REPLY_TEXT_MAX = 1000;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Firestore Timestamp, Date, ISO string or millis → ISO string ('' if unknown). */
function iso(v: unknown): string {
  if (!v) return '';
  if (typeof v === 'string') return Number.isNaN(Date.parse(v)) ? '' : v;
  if (typeof v === 'number') return new Date(v).toISOString();
  if (v instanceof Date) return v.toISOString();
  const ts = v as { toDate?: () => Date; seconds?: number };
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000).toISOString();
  return '';
}

const aspect = (v: unknown): number => (typeof v === 'number' && v >= 0 && v <= 5 ? v : 0);

export function mapReview(id: string, d: Record<string, unknown>): Review {
  const rating = Math.round(Number(d.rating));
  const a = (d.aspects && typeof d.aspects === 'object' ? d.aspects : {}) as Record<string, unknown>;
  const reply = d.reply && typeof d.reply === 'object' ? (d.reply as Record<string, unknown>) : null;
  const appointmentId = str(d.appointmentId);
  const author =
    str(d.authorName) || str(d.customerName) || str(d.userName) || str(d.reviewerName) || 'Primpy customer';
  return {
    id,
    venueId: str(d.barberId),
    userId: str(d.customerId) || str(d.userId),
    appointmentId,
    authorName: author.trim().split(/\s+/)[0] || 'Primpy customer',
    treatment: str(d.treatment) || str(d.serviceName),
    rating: rating >= 1 && rating <= 5 ? rating : 0,
    aspects: { clean: aspect(a.clean), value: aspect(a.value), punct: aspect(a.punct) },
    text: str(d.text) || str(d.comment) || str(d.reviewText),
    createdAt: iso(d.createdAt) || iso(d.timestamp) || iso(d.date),
    verified: appointmentId !== '' && appointmentId === id,
    reply: reply && str(reply.text) ? { text: str(reply.text), at: iso(reply.at) } : undefined,
  };
}

const newestFirst = (a: Review, b: Review) => b.createdAt.localeCompare(a.createdAt);

/** Public: every review of a venue (newest first). Works signed out. */
export async function fetchVenueReviews(venueId: string): Promise<Review[]> {
  if (!venueId) return [];
  const snap = await getDocs(
    query(collection(db, COLLECTION), where('barberId', '==', venueId), limit(MAX_VENUE_REVIEWS)),
  );
  return snap.docs
    .map((s) => mapReview(s.id, s.data() as Record<string, unknown>))
    .filter((r) => r.rating >= 1)
    .sort(newestFirst);
}

/** Booking ids the user has already reviewed (Primpy reviews, plus Snip ones that name a booking). */
export async function fetchReviewedAppointmentIds(userId: string): Promise<string[]> {
  if (!userId) return [];
  const [byCustomer, byUser] = await Promise.all([
    getDocs(query(collection(db, COLLECTION), where('customerId', '==', userId))),
    getDocs(query(collection(db, COLLECTION), where('userId', '==', userId))),
  ]);
  const ids = new Set<string>();
  [...byCustomer.docs, ...byUser.docs].forEach((s) => {
    const r = mapReview(s.id, s.data() as Record<string, unknown>);
    if (r.appointmentId) ids.add(r.appointmentId);
  });
  return [...ids];
}

/** The user's review of one booking, if any. */
export async function fetchReviewForAppointment(appointmentId: string): Promise<Review | null> {
  const snap = await getDoc(doc(db, COLLECTION, appointmentId));
  return snap.exists() ? mapReview(snap.id, snap.data() as Record<string, unknown>) : null;
}

export class ReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewError';
  }
}

export interface NewReview {
  venueId: string;
  venueName: string;
  userId: string;
  appointmentId: string;
  authorName: string;
  treatment: string;
  rating: number;
  aspects: Review['aspects'];
  text: string;
}

/**
 * Post a verified review of a past booking. The rules refuse it unless the booking is the
 * user's, at this venue, and has happened; and refuse a second review of the same booking.
 */
export async function createReview(r: NewReview): Promise<void> {
  const rating = Math.round(r.rating);
  if (rating < 1 || rating > 5) throw new ReviewError('Choose a star rating');
  const text = r.text.trim().slice(0, REVIEW_TEXT_MAX);
  const clamp = (n: number) => Math.min(5, Math.max(0, Math.round(n) || 0));
  try {
    await setDoc(doc(db, COLLECTION, r.appointmentId), {
      barberId: r.venueId,
      customerId: r.userId,
      userId: r.userId,
      appointmentId: r.appointmentId,
      rating,
      text,
      aspects: { clean: clamp(r.aspects.clean), value: clamp(r.aspects.value), punct: clamp(r.aspects.punct) },
      treatment: r.treatment.slice(0, 300),
      authorName: r.authorName.trim().split(/\s+/)[0]?.slice(0, 60) || 'Primpy customer',
      barberName: r.venueName.slice(0, 200),
      createdAt: serverTimestamp(),
      source: 'primpy-web',
    });
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'permission-denied') {
      const existing = await fetchReviewForAppointment(r.appointmentId).catch(() => null);
      throw new ReviewError(
        existing
          ? 'You’ve already reviewed this visit.'
          : 'You can review a booking once your appointment has happened.',
      );
    }
    throw new ReviewError('Could not post your review. Check your connection and try again.');
  }
  // Snip links a booking to its review with `customerReviewId`. Best effort: the review stands either way.
  await updateDoc(doc(db, 'appointments', r.appointmentId), { customerReviewId: r.appointmentId }).catch(() => undefined);
}

/** Author removes their own verified review. */
export async function deleteMyReview(reviewId: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTION, reviewId));
}

/** Account deletion: remove the user's verified reviews (older Snip reviews stay; the rules don't let authors delete those). */
export async function deleteMyReviews(userId: string): Promise<void> {
  if (!userId) return;
  const snap = await getDocs(query(collection(db, COLLECTION), where('customerId', '==', userId))).catch(() => null);
  if (!snap) return;
  await Promise.all(
    snap.docs
      .filter((s) => mapReview(s.id, s.data() as Record<string, unknown>).verified)
      .map((s) => deleteDoc(s.ref).catch(() => undefined)),
  );
}

/** Venue owner: add or edit the public reply to a review of their venue. */
export async function replyToReview(reviewId: string, text: string): Promise<void> {
  const t = text.trim();
  if (!t) throw new ReviewError('Write a reply first');
  if (t.length > REPLY_TEXT_MAX) throw new ReviewError(`Keep replies under ${REPLY_TEXT_MAX} characters`);
  try {
    await updateDoc(doc(db, COLLECTION, reviewId), { reply: { text: t, at: serverTimestamp() } });
  } catch (e) {
    if ((e as { code?: string }).code === 'permission-denied')
      throw new ReviewError('Only the venue can reply to its reviews.');
    throw new ReviewError('Could not save your reply. Try again.');
  }
}

/* ---------- Summaries for the venue page ---------- */

export interface ReviewSummary {
  count: number;
  average: number;
  /** Share of reviews per star, 5★ first: [{ stars, count, pct }]. */
  dist: { stars: number; count: number; pct: number }[];
  /** Average per aspect over reviews that rated it (null when none did). */
  aspects: Record<keyof Review['aspects'], number | null>;
  verifiedCount: number;
}

export function summarizeReviews(reviews: Review[]): ReviewSummary {
  const n = reviews.length;
  const dist = [5, 4, 3, 2, 1].map((stars) => {
    const count = reviews.filter((r) => r.rating === stars).length;
    return { stars, count, pct: n ? Math.round((count / n) * 100) : 0 };
  });
  const avgOf = (k: keyof Review['aspects']) => {
    const xs = reviews.map((r) => r.aspects[k]).filter((x) => x > 0);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  return {
    count: n,
    average: n ? reviews.reduce((a, r) => a + r.rating, 0) / n : 0,
    dist,
    aspects: { clean: avgOf('clean'), value: avgOf('value'), punct: avgOf('punct') },
    verifiedCount: reviews.filter((r) => r.verified).length,
  };
}

export type ReviewSort = 'newest' | 'highest' | 'lowest';

export function sortReviews(reviews: Review[], sort: ReviewSort): Review[] {
  const out = [...reviews];
  if (sort === 'newest') return out.sort(newestFirst);
  const dir = sort === 'highest' ? -1 : 1;
  return out.sort((a, b) => (a.rating - b.rating) * dir || newestFirst(a, b));
}

/** "Today", "3 days ago", "2 weeks ago", else a date. */
export function reviewAge(isoTime: string): string {
  if (!isoTime) return '';
  const days = Math.floor((Date.now() - new Date(isoTime).getTime()) / 86400000);
  if (days < 1) return 'Today';
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (days < 30) return `${Math.floor(days / 7)} week${days < 14 ? '' : 's'} ago`;
  return new Date(isoTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
