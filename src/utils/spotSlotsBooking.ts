import type { AppointmentStatus } from '../types';

/** Booked on Spot Slots and copied here by its webhook. Primpy can't move, cancel or refund it. */
export const isSpotSlotsBooking = (b: { source?: unknown }) => b.source === 'spotslots-webhook';

/** The copy says 'confirmed' for a live booking, which this app calls 'scheduled'. */
export function bookingStatus(d: { source?: unknown; status?: unknown }): AppointmentStatus {
  if (isSpotSlotsBooking(d) && d.status === 'confirmed') return 'scheduled';
  return (d.status as AppointmentStatus) ?? 'scheduled';
}
