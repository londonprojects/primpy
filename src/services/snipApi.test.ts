import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// --- Mock the firebase module snipApi depends on -------------------------------
// snipApi only needs API_BASE_URL and auth from it. londonTime (pure) runs for real,
// so the test also exercises the real London-time epoch/label computation.
// vi.mock is hoisted above the file, so the mock fn must be created via vi.hoisted.
const { getIdToken } = vi.hoisted(() => ({ getIdToken: vi.fn(async () => 'id-token-abc') }));
vi.mock('../firebase', () => ({
  API_BASE_URL: 'https://snip.test',
  auth: { currentUser: { getIdToken } },
}));

import {
  cancelBooking,
  confirmPayment,
  createBooking,
  createPaymentIntent,
  rescheduleBooking,
  SnipApiError,
  londonEpochMs,
} from './snipApi';

// --- A tiny in-memory stand-in for the Snip booking server ---------------------
// Routes POSTs to /api/snip/* and keeps just enough state to model the booking
// lifecycle: a slot can only be held once, and a held booking can be paid,
// moved, or cancelled (with a refund). Every request is recorded so the test
// can assert what the client actually sent.

interface Recorded { method: string; path: string; token?: string; body: any }

function makeServer() {
  const recorded: Recorded[] = [];
  const heldSlots = new Set<number>(); // startsAtMs values currently booked
  let nextId = 1;
  const bookings = new Map<string, { startsAtMs: number; priceCents: number; paid: boolean }>();

  const json = (status: number, data: unknown) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/api\/snip/, '');
    const method = init?.method ?? 'GET';
    const token = (init?.headers as Record<string, string>)?.Authorization?.replace('Bearer ', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    recorded.push({ method, path, token, body });

    // Create a booking (takes the slot lock, prices server-side).
    if (method === 'POST' && path === '/bookings') {
      if (heldSlots.has(body.startsAtMs)) return json(409, { code: 'SLOT_TAKEN', error: 'Slot taken' });
      heldSlots.add(body.startsAtMs);
      const id = `appt_${nextId++}`;
      const priceCents = body.serviceIds.length * 4500; // pretend each treatment is £45
      const amountDueCents = body.paymentMethod === 'venue' ? 0 : priceCents;
      bookings.set(id, { startsAtMs: body.startsAtMs, priceCents, paid: false });
      return json(201, {
        appointmentId: id,
        status: amountDueCents === 0 ? 'scheduled' : 'pending_payment',
        priceCents,
        amountDueCents,
        currency: 'gbp',
        paymentMethod: body.paymentMethod,
        holdExpiresAtMs: amountDueCents === 0 ? null : Date.now() + 600_000,
      });
    }

    const apptMatch = path.match(/^\/appointments\/([^/]+)\/(payment-intent|confirm-payment|cancel|reschedule)$/);
    if (method === 'POST' && apptMatch) {
      const id = decodeURIComponent(apptMatch[1]);
      const action = apptMatch[2];
      const booking = bookings.get(id);
      if (!booking) return json(404, { code: 'NOT_FOUND', error: 'No such booking' });

      if (action === 'payment-intent') {
        return json(200, {
          clientSecret: `pi_${id}_secret`,
          paymentIntentId: `pi_${id}`,
          amountCents: booking.priceCents,
          holdExpiresAtMs: Date.now() + 600_000,
        });
      }
      if (action === 'confirm-payment') {
        booking.paid = true;
        return json(200, { paymentStatus: 'paid' });
      }
      if (action === 'reschedule') {
        booking.startsAtMs = body.startsAtMs;
        return json(200, { startsAtMs: body.startsAtMs });
      }
      if (action === 'cancel') {
        heldSlots.delete(booking.startsAtMs);
        bookings.delete(id);
        // Full refund of whatever was paid.
        return json(200, { status: 'cancelled', refundedCents: booking.paid ? booking.priceCents : 0 });
      }
    }

    return json(404, { code: 'NOT_FOUND', error: `Unhandled ${method} ${path}` });
  };

  return { recorded, fetchImpl, heldSlots };
}

let server: ReturnType<typeof makeServer>;

beforeEach(() => {
  server = makeServer();
  vi.stubGlobal('fetch', server.fetchImpl as unknown as typeof fetch);
  getIdToken.mockClear();
  getIdToken.mockResolvedValue('id-token-abc');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Snip booking API — full lifecycle', () => {
  it('books, pays, reschedules and cancels one appointment end to end', async () => {
    // 1. Book two treatments, paying in full.
    const booking = await createBooking({
      venueId: 'venue-1',
      treatmentIds: ['cut', 'tint'],
      date: '2026-12-15',
      time: '14:30',
      paymentMethod: 'full',
      notes: '  please use fragrance-free products  ',
    });
    expect(booking.appointmentId).toBe('appt_1');
    expect(booking.status).toBe('pending_payment');
    expect(booking.priceCents).toBe(9000);
    expect(booking.amountDueCents).toBe(9000);

    // The client translated the request into Snip's wire shape...
    const createReq = server.recorded.find((r) => r.path === '/bookings')!;
    expect(createReq.method).toBe('POST');
    expect(createReq.token).toBe('id-token-abc'); // signed-in user's token is sent
    expect(createReq.body).toMatchObject({
      barberId: 'venue-1',
      serviceIds: ['cut', 'tint'],
      startsAtMs: londonEpochMs('2026-12-15', '14:30'),
      dateLabel: '15 December 2026',
      timeLabel: '14:30',
      paymentMethod: 'full',
      source: 'primpy-web',
    });
    // ...and trimmed/forwarded the note.
    expect(createReq.body.notes).toBe('please use fragrance-free products');

    // 2. Create a payment intent for the server-set amount.
    const intent = await createPaymentIntent(booking.appointmentId);
    expect(intent.clientSecret).toBe('pi_appt_1_secret');
    expect(intent.amountCents).toBe(9000);

    // 3. Confirm payment (after Stripe succeeds).
    const confirmed = await confirmPayment(booking.appointmentId);
    expect(confirmed.paymentStatus).toBe('paid');

    // 4. Move it to a new slot.
    const moved = await rescheduleBooking(booking.appointmentId, '2026-12-16', '10:00');
    expect(moved.startsAtMs).toBe(londonEpochMs('2026-12-16', '10:00'));

    // 5. Cancel — a paid booking is refunded in full.
    const cancelled = await cancelBooking(booking.appointmentId);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.refundedCents).toBe(9000);
  });

  it('maps a taken slot (409) to a friendly SnipApiError', async () => {
    const slot = { venueId: 'venue-1', treatmentIds: ['cut'], date: '2026-12-15', time: '14:30', paymentMethod: 'full' as const };
    await createBooking(slot); // first booking takes the slot

    await expect(createBooking(slot)).rejects.toMatchObject({
      status: 409,
      code: 'SLOT_TAKEN',
      message: 'Someone has just booked that time. Please pick another.',
    });
  });

  it('refuses to call the API when nobody is signed in', async () => {
    getIdToken.mockResolvedValueOnce(undefined as unknown as string);
    const err = await createBooking({
      venueId: 'venue-1', treatmentIds: ['cut'], date: '2026-12-15', time: '14:30', paymentMethod: 'venue',
    }).catch((e) => e);
    expect(err).toBeInstanceOf(SnipApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe('UNAUTHENTICATED');
    // No request should have left the client.
    expect(server.recorded).toHaveLength(0);
  });

  it('turns a network failure into a friendly offline error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch);
    const err = await cancelBooking('appt_1').catch((e) => e);
    expect(err).toBeInstanceOf(SnipApiError);
    expect(err.code).toBe('NETWORK');
    expect(err.message).toMatch(/offline/i);
  });
});
