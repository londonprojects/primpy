import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useVenue } from '../hooks/useVenues';
import { useAuth } from '../context/AuthContext';
import { useUserData } from '../context/UserDataContext';
import { createAppointment } from '../services/appointments';
import { PRIMPY_COMPANY_ID, openSpotSlotsService, spotCheckoutIds } from '../services/spotSlots';
import { ONLINE_PAYMENTS } from '../config/payments';
import {
  completeBookingPayment,
  dueNow,
  listCards,
  newAttemptId,
  startBookingPayment,
  type SavedCard,
  type StartedPayment,
} from '../services/payments';
import FloatingBar, { BarSpacer } from '../components/FloatingBar';
import PointsHint from '../components/PointsHint';
import StripeForm, { confirmWithSavedCard } from '../components/StripeForm';
import TrustStrip, { freeCancelHours } from '../components/TrustStrip';
import { LoginGate, Spinner } from '../components/ui';
import { bookUrl, readBookingParams } from '../utils/booking';
import { money, whenText } from '../utils/format';
import type { PaymentMethod } from '../types';
import NotFoundPage from './NotFoundPage';

/**
 * Step 3 of booking. Pay at the venue, or — when Primpy card payments are switched on
 * (src/config/payments.ts) — pay a deposit or in full by card now. With payments off, card
 * checkout stays on the Spot Slots widget as before.
 */
export default function PayPage() {
  const { id } = useParams<{ id: string }>();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { venue, loading } = useVenue(id);
  const { reloadBookings } = useUserData();
  const params = readBookingParams(sp);

  const [method, setMethod] = useState<PaymentMethod>('venue');
  const [cards, setCards] = useState<SavedCard[]>([]);
  const [cardId, setCardId] = useState<string>('new');
  const [saveCard, setSaveCard] = useState(true);
  const [intent, setIntent] = useState<StartedPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const creating = useRef(false);
  const attempt = useRef(newAttemptId());

  const items = useMemo(() => venue?.treatments.filter((t) => params.t.includes(t.id)) ?? [], [venue, params.t]);
  const cardsOn = ONLINE_PAYMENTS && !!venue && !venue.example;

  useEffect(() => {
    if (!cardsOn || !user) return;
    let live = true;
    listCards()
      .then((c) => {
        if (!live) return;
        setCards(c);
        if (c.length) setCardId(c[0].id);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [cardsOn, user]);

  if (loading || authLoading) return <Spinner />;
  if (!venue) return <NotFoundPage kind="venue" />;
  if (!items.length || !params.d || !params.time) return <Navigate to={bookUrl(venue.id, params)} replace />;
  if (!user)
    return (
      <div className="wrap w780 page">
        <LoginGate title="Almost there" text="Log in to confirm your booking." />
      </div>
    );

  const total = items.reduce((a, t) => a + t.price, 0);
  const when = whenText(params.d, params.time);
  const now = dueNow(method, total, venue.deposit);
  // Spot Slots card checkout (each treatment gets its own day and time) when Primpy's own card payments are off.
  const checkoutIds = !cardsOn && !venue.example && PRIMPY_COMPANY_ID ? spotCheckoutIds(items) : null;
  const canPayOnline = cardsOn && total > 0;

  const choose = (m: PaymentMethod) => {
    if (busy || intent) return;
    setMethod(m);
    setError('');
    attempt.current = newAttemptId(); // a different amount is a different checkout
  };

  const finish = async (paymentIntentId: string) => {
    const apptId = await completeBookingPayment(paymentIntentId);
    reloadBookings();
    navigate(`/booked/${apptId}`, { replace: true });
  };

  const fail = (e: unknown) => {
    creating.current = false;
    attempt.current = newAttemptId(); // retry with a fresh PaymentIntent (the server releases a failed one)
    setIntent(null);
    setError(e instanceof Error ? e.message : 'Something went wrong');
    setBusy(false);
  };

  const confirm = async () => {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError('');
    try {
      if (method === 'venue') {
        const apptId = await createAppointment({
          userId: user.id,
          venueId: venue.id,
          venueName: venue.name,
          treatments: items.map((t) => ({ id: t.id, name: t.name, price: t.price, duration: t.duration })),
          date: params.d!,
          time: params.time!,
          notes: params.notes,
          paymentMethod: 'venue',
        });
        reloadBookings();
        navigate(`/booked/${apptId}`, { replace: true });
        return;
      }
      const saved = cardId !== 'new' ? cardId : undefined;
      const started = await startBookingPayment({
        venueId: venue.id,
        treatmentIds: items.map((t) => t.id),
        date: params.d!,
        time: params.time!,
        notes: params.notes,
        method,
        attemptId: attempt.current,
        paymentMethodId: saved,
        saveCard: !saved && saveCard,
      });
      if (saved) {
        await confirmWithSavedCard(started.clientSecret);
        await finish(started.paymentIntentId);
        return;
      }
      setIntent(started); // show the card form; StripeForm calls onPaid
      setBusy(false);
    } catch (e) {
      fail(e);
    }
  };

  const onPaid = async () => {
    if (!intent) return;
    setBusy(true);
    try {
      await finish(intent.paymentIntentId);
    } catch (e) {
      fail(e);
    }
  };

  const ctaText =
    method === 'venue' ? 'Confirm booking' : cardId !== 'new' ? `Pay ${money(now)}` : 'Continue to payment';

  return (
    <>
      <div className="wrap w780" style={{ paddingTop: 24, paddingBottom: 48 }}>
        <div className="stepper">
          <button className="done" onClick={() => navigate(`/venue/${venue.id}?t=${params.t.join(',')}`)}>
            ✓ {items.length} treatment{items.length === 1 ? '' : 's'}
          </button>
          <span className="sep" />
          <button className="done" onClick={() => navigate(bookUrl(venue.id, { ...params, time: params.time }))}>
            ✓ {when}
          </button>
          <span className="sep" />
          <span className="cur">3 · {canPayOnline ? 'Pay' : 'Confirm'}</span>
        </div>
        <h1 className="h-flow" style={{ marginBottom: 24 }}>{canPayOnline ? 'How would you like to pay?' : 'Confirm your booking'}</h1>

        <div role="radiogroup" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Option on={method === 'venue'} onClick={() => choose('venue')} title="Pay at the venue" sub="Nothing to pay today" />
          {canPayOnline && venue.deposit ? (
            <Option
              on={method === 'deposit'}
              onClick={() => choose('deposit')}
              title={`Pay a ${Math.round(venue.deposit * 100)}% deposit`}
              sub={`${money(dueNow('deposit', total, venue.deposit))} now by card, the rest at the venue`}
            />
          ) : null}
          {canPayOnline ? (
            <Option on={method === 'full'} onClick={() => choose('full')} title="Pay in full now" sub={`${money(total)} by card`} />
          ) : null}
          {checkoutIds && (
            <button className="radio-card" onClick={() => void openSpotSlotsService(checkoutIds, PRIMPY_COMPANY_ID)} style={{ textAlign: 'left' }}>
              <span className="dot" />
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>Pay online by card</div>
                <div className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                  {items.length > 1 ? 'Pick a day and time for each treatment, then pay once' : 'Choose your time and pay securely'}
                </div>
              </div>
            </button>
          )}
        </div>

        {method !== 'venue' && !intent && (
          <div className="card card-pad" style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontWeight: 700 }}>Card</div>
            {cards.map((c) => (
              <label key={c.id} className="row" style={{ gap: 10, cursor: 'pointer', fontSize: 15 }}>
                <input type="radio" name="card" checked={cardId === c.id} onChange={() => { setCardId(c.id); attempt.current = newAttemptId(); }} />
                <span style={{ textTransform: 'capitalize' }}>{c.brand}</span> •••• {c.last4}
                <span className="muted" style={{ fontSize: 13 }}>{c.exp}</span>
              </label>
            ))}
            {cards.length > 0 && (
              <label className="row" style={{ gap: 10, cursor: 'pointer', fontSize: 15 }}>
                <input type="radio" name="card" checked={cardId === 'new'} onChange={() => { setCardId('new'); attempt.current = newAttemptId(); }} />
                Use a new card
              </label>
            )}
            {cardId === 'new' && (
              <label className="row" style={{ gap: 10, cursor: 'pointer', fontSize: 14 }}>
                <input type="checkbox" checked={saveCard} onChange={(e) => { setSaveCard(e.target.checked); attempt.current = newAttemptId(); }} />
                Save this card for next time
              </label>
            )}
            <div className="muted" style={{ fontSize: 13 }}>
              Your card is checked now and only charged once your booking is confirmed. Test mode: use card 4242 4242 4242 4242.
            </div>
          </div>
        )}

        {intent && (
          <div className="card card-pad" style={{ marginTop: 16 }}>
            <div style={{ fontWeight: 700, marginBottom: 12 }}>Pay {money(intent.amount)}</div>
            <StripeForm
              clientSecret={intent.clientSecret}
              kind="payment"
              cta={busy ? 'Booking…' : `Pay ${money(intent.amount)}`}
              onDone={onPaid}
              onCancel={() => {
                setIntent(null);
                creating.current = false;
              }}
            />
          </div>
        )}

        <div className="card card-pad" style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 15 }}>
          <div className="sum-row"><span className="muted">Subtotal</span><span>{money(total)}</span></div>
          <div className="sum-row" style={{ paddingTop: 10, borderTop: '1px solid var(--hair)', fontWeight: 700, fontSize: 17 }}>
            <span>Due now</span>
            <span>{money(now)}</span>
          </div>
          <div className="sum-row muted"><span>Due at venue</span><span>{money(Math.max(0, total - now))}</span></div>
          <PointsHint amount={total} prepaid={method !== 'venue'} prepaidAmount={now} />
          <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            Free changes up to {freeCancelHours(venue)} hours before
            {method !== 'venue' ? ', with a full refund. Cancel later than that and the venue keeps what you paid' : ''}.{' '}
            <button className="btn-text" style={{ fontSize: 13, fontWeight: 700 }} onClick={() => navigate('/help')}>
              Cancellation policy
            </button>
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          <TrustStrip venue={venue} />
        </div>
        {error && <div className="err">{error}</div>}
        <BarSpacer />
      </div>

      {!intent && (
        <FloatingBar
          title={when}
          sub={method === 'venue' ? `Pay ${money(total)} at the venue` : `${money(now)} now${total - now > 0 ? ` · ${money(total - now)} at the venue` : ''}`}
          cta={busy ? (method === 'venue' ? 'Booking…' : 'Please wait…') : ctaText}
          disabled={busy}
          onCta={confirm}
        />
      )}
    </>
  );
}

function Option({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub: string }) {
  return (
    <button type="button" className={`radio-card${on ? ' on' : ''}`} role="radio" aria-checked={on} onClick={onClick} style={{ textAlign: 'left' }}>
      <span className="dot" />
      <div>
        <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
        <div className="muted" style={{ fontSize: 14, marginTop: 2 }}>{sub}</div>
      </div>
    </button>
  );
}
