import { useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useVenue } from '../hooks/useVenues';
import { useAuth } from '../context/AuthContext';
import { useUserData } from '../context/UserDataContext';
import { createAppointment } from '../services/appointments';
import { PRIMPY_COMPANY_ID, openSpotSlotsService, spotCheckoutIds } from '../services/spotSlots';
import FloatingBar, { BarSpacer } from '../components/FloatingBar';
import TrustStrip, { freeCancelHours } from '../components/TrustStrip';
import { LoginGate, Spinner } from '../components/ui';
import { bookUrl, readBookingParams } from '../utils/booking';
import { money, whenText } from '../utils/format';
import NotFoundPage from './NotFoundPage';

/**
 * Step 3 of booking: confirm pay-at-venue booking (online card checkout is
 * handled directly by the Spot Slots widget targeted to each service).
 */
export default function PayPage() {
  const { id } = useParams<{ id: string }>();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { venue, loading } = useVenue(id);
  const { reloadBookings } = useUserData();
  const params = readBookingParams(sp);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const creating = useRef(false);

  const items = useMemo(() => venue?.treatments.filter((t) => params.t.includes(t.id)) ?? [], [venue, params.t]);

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
  // Card checkout on Spot Slots when every chosen treatment is bookable there (each gets its own day and time).
  const checkoutIds = !venue.example && PRIMPY_COMPANY_ID ? spotCheckoutIds(items) : null;

  const confirm = async () => {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError('');
    try {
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
    } catch (e) {
      creating.current = false;
      setError(e instanceof Error ? e.message : 'Something went wrong');
      setBusy(false);
    }
  };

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
          <span className="cur">3 · Confirm</span>
        </div>
        <h1 className="h-flow" style={{ marginBottom: 24 }}>Confirm your booking</h1>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="radio-card on" role="radio" aria-checked={true}>
            <span className="dot" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>Pay at the venue</div>
              <div className="muted" style={{ fontSize: 14, marginTop: 2 }}>Nothing to pay today</div>
            </div>
          </div>
          {checkoutIds && (
            <button
              className="radio-card"
              onClick={() => void openSpotSlotsService(checkoutIds, PRIMPY_COMPANY_ID)}
              style={{ textAlign: 'left' }}
            >
              <span className="dot" />
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>Pay online by card</div>
                <div className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                  {items.length > 1
                    ? 'Pick a day and time for each treatment, then pay once'
                    : 'Choose your time and pay securely'}
                </div>
              </div>
            </button>
          )}
        </div>

        <div className="card card-pad" style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 15 }}>
          <div className="sum-row"><span className="muted">Subtotal</span><span>{money(total)}</span></div>
          <div className="sum-row" style={{ paddingTop: 10, borderTop: '1px solid var(--hair)', fontWeight: 700, fontSize: 17 }}>
            <span>Due now</span>
            <span>{money(0)}</span>
          </div>
          <div className="sum-row muted"><span>Due at venue</span><span>{money(total)}</span></div>
          <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            Free changes up to {freeCancelHours(venue)} hours before.{' '}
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

      <FloatingBar
        title={when}
        sub={`Pay ${money(total)} at the venue`}
        cta={busy ? 'Booking…' : 'Confirm booking'}
        disabled={busy}
        onCta={confirm}
      />
    </>
  );
}
