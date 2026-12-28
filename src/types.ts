/**
 * Shared types for Primpy. These mirror the Snip Firestore data model so the
 * two apps read/write the same backend. In Primpy's beauty/wellness framing a
 * "venue" is a provider document (a `users` doc with role `barber`/`admin`) and
 * a "treatment" is one of that provider's `barberServices` entries.
 */

export type UserRole = 'customer' | 'barber' | 'admin';

export interface AppUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  avatar?: string;
  emailVerified: boolean;
}

/** One bookable treatment offered by a venue (maps to a `barberServices` row). */
export interface Treatment {
  id: string;
  name: string;
  /** Minutes. */
  duration: number;
  /** In the backend's currency (GBP for Treatwell-style venues). */
  price: number;
  description?: string;
  category?: string;
  /** Heading the treatment is grouped under on the venue page. */
  group: string;
  /** Spot Slots Experience ID synced from Primpy backend (Model A). Null until synced. */
  spotExperienceId?: string | null;
  /**
   * Whether Spot Slots has booking switched on for it (set by the sync).
   * False = on Spot Slots as a draft (e.g. payouts not set up), so no card checkout.
   * Missing on older or hand-linked services, which are treated as bookable.
   */
  spotBookingEnabled?: boolean;
  /** Legacy alias for spotExperienceId. */
  spotSlotsTourId?: string;
}

/** A bookable venue — salon, spa, nail bar, barbershop, clinic, etc. */
export interface Venue {
  id: string;
  name: string;
  tagline: string;
  rating: number;
  totalReviews: number;
  image: string;
  /** Hero image first, then any extra photos. */
  photos: string[];
  address: string;
  city: string;
  /** Short neighbourhood label for cards ("Shoreditch"). */
  area: string;
  /** Category ids this venue matches (derived from its treatments). */
  categories: string[];
  treatments: Treatment[];
  bio?: string;
  phone?: string;
  /** Fraction of the total taken as a deposit (0.2 = 20%). Absent = no deposit. */
  deposit?: number;
  coordinate?: { latitude: number; longitude: number };
  /** Spot Slots company id for embedded booking & Stripe checkout. */
  spotSlotsCompanyId?: string;
  /** Optional default Spot Slots experience/tour id for this venue. */
  spotSlotsTourId?: string;
  /** Built-in fictional example (shown only when there are no real venues); not bookable. */
  example?: boolean;
  // --- SUPPLY agent: multi-city + claim your listing ---
  /** City slug from src/config/cities.ts (derived from the venue doc; default "london"). */
  citySlug?: string;
  /** Imported by the listing API and not yet claimed by its owner: show "Is this your business?". */
  claimable?: boolean;
  // --- end SUPPLY ---
  // --- REVIEWS agent ---
  /** Free cancellation window in hours from the venue doc (`cancellationHours`); absent = site default. */
  cancellationHours?: number;
  /** Weekly hours from the venue doc: { monday: 'HH:MM-HH:MM' | 'closed', … }; absent days use the site default. */
  openingHours?: Partial<Record<'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday', string>>;
  // --- end REVIEWS ---
}

export type AppointmentStatus = 'scheduled' | 'completed' | 'cancelled' | 'no-show';
export type PaymentMethod = 'venue' | 'deposit' | 'full';

export interface Appointment {
  id: string;
  userId: string;
  /** Venue (provider) id — stored as `barberId` in the shared backend. */
  barberId: string;
  barberName: string;
  /** First treatment id (kept for Snip); `serviceIds` holds all of them. */
  serviceId: string;
  serviceIds: string[];
  /** Treatment names joined with ", ". */
  serviceName: string;
  date: string;
  time: string;
  /** Total minutes, when known. */
  duration?: number;
  status: AppointmentStatus;
  price: number;
  paymentMethod: PaymentMethod;
  /** Amount already paid online. */
  amountPaid: number;
  /** Stripe PaymentIntent for a booking paid on Primpy (deposit / full). Cancel these through the server. */
  paymentIntentId?: string;
  /** Who cancelled, when the server records it ('customer' from primpy_cancelBooking). */
  cancelledBy?: string;
  /** Which app or server wrote the booking, e.g. 'primpy-web'. */
  source?: string;
  notes?: string;
  createdAt?: string;
}

// --- REVIEWS agent: a `reviews` doc (shared with Snip; see src/services/reviews.ts) ---
export interface Review {
  id: string;
  /** Venue uid — stored as `barberId`. */
  venueId: string;
  /** Author uid — stored as `customerId` (and `userId`). */
  userId: string;
  /** Booking reviewed; '' on older Snip reviews that don't say. */
  appointmentId: string;
  authorName: string;
  treatment: string;
  /** 1–5. */
  rating: number;
  /** 0 = not rated. Older Snip reviews have none. */
  aspects: { clean: number; value: number; punct: number };
  text: string;
  /** ISO time; '' when unknown. */
  createdAt: string;
  /** Posted by the customer of a past booking at this venue (doc id == booking id, checked by the rules). */
  verified: boolean;
  /** The venue's public answer. */
  reply?: { text: string; at: string };
}
// --- end REVIEWS ---
