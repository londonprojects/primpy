import type { Appointment } from '../types';
import { isSpotSlotsBooking } from './spotSlotsBooking.ts'; // extension: the node test loads this file

/**
 * What deleting an account has to cancel. A card-paid Primpy booking must go through
 * primpy_cancelBooking, which refunds by the venue's policy; the database rules refuse a direct write.
 */

/** A booking Primpy may still be holding the customer's card money for. */
function holdsCardMoney(b: Appointment, today: string): boolean {
  if (b.source !== 'primpy-web' || !b.paymentIntentId || !(b.amountPaid > 0) || b.date < today) return false;
  // Cancelled by the customer with money still recorded is either a late cancellation (asking the
  // server again changes nothing) or a refund that failed after the cancel (asking again makes it).
  if (b.status === 'cancelled') return b.cancelledBy === 'customer';
  return ['scheduled', 'confirmed', 'rescheduled'].includes(b.status);
}

/** `external` stays as it is: deleting the account can't cancel or refund a Spot Slots booking. */
export function planDeletion(bookings: Appointment[], today: string): { paid: Appointment[]; other: Appointment[]; external: Appointment[] } {
  const upcoming = bookings.filter((b) => b.status === 'scheduled' && b.date >= today);
  const paid = bookings.filter((b) => holdsCardMoney(b, today));
  const other = upcoming.filter((b) => !isSpotSlotsBooking(b) && !paid.includes(b));
  return { paid, other, external: upcoming.filter(isSpotSlotsBooking) };
}

export class RefundFailed extends Error {
  booking: Appointment;
  /** Paid bookings already cancelled before this one failed. */
  done: number;
  constructor(booking: Appointment, done: number, cause: unknown) {
    super('Refund failed', { cause });
    this.booking = booking;
    this.done = done;
  }
}

/**
 * Cancel paid bookings one at a time, before anything else is touched. The first failure stops
 * deletion, so an account is never removed while its money is still held.
 */
export async function cancelPaidBookings(paid: Appointment[], cancel: (id: string) => Promise<unknown>): Promise<void> {
  for (const [done, booking] of paid.entries()) {
    try {
      await cancel(booking.id);
    } catch (e) {
      throw new RefundFailed(booking, done, e);
    }
  }
}
