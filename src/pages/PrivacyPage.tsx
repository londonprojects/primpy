import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { deleteMyReviews } from '../services/reviews';
import { deletePushData } from '../pwa/push'; // APP agent
import { useAuth } from '../context/AuthContext';
import { useUserData } from '../context/UserDataContext';
import { cancelAppointment, fetchMyAppointments } from '../services/appointments';
import { cancelPaidBooking } from '../services/payments';
import { fetchVenue } from '../services/venues';
import { freeCancelHours } from '../components/TrustStrip';
import { BackLink, LoginGate, Spinner, ToggleRow } from '../components/ui';
import { cancelPaidBookings, planDeletion, RefundFailed } from '../utils/accountDeletion';
import { dayParts, money, msUntil, todayISO } from '../utils/format';
import type { Appointment } from '../types';
import { download } from '../utils/files';
import { authErrorMessage } from '../utils/authError';

const TOGGLES: ['personal' | 'analytics', string, string][] = [
  ['personal', 'Personalised recommendations', 'Use my bookings to suggest venues'],
  ['analytics', 'Product analytics', 'Help improve Primpy with anonymous usage data'],
];

/** What happens to the money on one card-paid booking if the account is deleted now. */
interface Refund {
  booking: Appointment;
  hours: number;
  late: boolean;
}

const describe = (b: Appointment) => {
  const d = dayParts(b.date);
  return `${b.serviceName} at ${b.barberName} on ${d.dow} ${d.dnum} ${d.mon}, ${b.time}`;
};

interface BookingCheck {
  refunds: Refund[];
  /** Spot Slots bookings, which deletion leaves in place. */
  external: Appointment[];
}

async function checkBookings(userId: string): Promise<BookingCheck> {
  const { paid, external } = planDeletion(await fetchMyAppointments(userId), todayISO());
  const refunds = await Promise.all(
    paid
      .filter((b) => b.status !== 'cancelled')
      .map(async (booking) => {
        // The venue's own free-cancellation window; the server applies the same rule.
        const hours = freeCancelHours(await fetchVenue(booking.barberId));
        return { booking, hours, late: msUntil(booking.date, booking.time) < hours * 3600000 };
      }),
  );
  return { refunds, external };
}

export default function PrivacyPage() {
  const { user, loading, deleteAccount } = useAuth();
  const { extras, updateExtras, bookings, reloadBookings } = useUserData();
  const navigate = useNavigate();
  const [msg, setMsg] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  const [delErr, setDelErr] = useState('');
  const [busy, setBusy] = useState(false);
  /** null until the open dialog has checked the bookings. */
  const [check, setCheck] = useState<BookingCheck | null>(null);

  if (loading) return <Spinner />;
  if (!user)
    return (
      <div className="wrap w780 page">
        <LoginGate title="Privacy & data" text="Log in to manage your privacy settings." />
      </div>
    );

  const downloadData = () => {
    const data = { profile: user, preferences: extras, bookings, exportedAt: new Date().toISOString() };
    download('primpy-data.json', JSON.stringify(data, null, 2), 'application/json');
    setMsg('Your data has been downloaded as a file.');
  };

  const openDelete = () => {
    setDelOpen(true);
    setDelErr('');
    setCheck(null);
    checkBookings(user.id)
      .then(setCheck)
      .catch(() => setDelErr('We couldn’t check your bookings, so nothing has been deleted. Close this and try again.'));
  };

  const confirmDelete = async () => {
    setBusy(true);
    setDelErr('');
    try {
      await deleteAccount(async () => {
        // Read again now: the list loaded earlier may be stale.
        const { paid, other } = planDeletion(await fetchMyAppointments(user.id), todayISO());
        await cancelPaidBookings(paid, cancelPaidBooking);
        await Promise.all([
          ...other.map((b) => cancelAppointment(b.id)),
          deleteMyReviews(user.id), // REVIEWS agent
          deletePushData(user.id), // APP agent: device tokens + offers opt-in
        ]);
      });
      navigate('/');
    } catch (e) {
      reloadBookings();
      const code = (e as { code?: string }).code;
      if (e instanceof RefundFailed) {
        const already = e.done ? ` ${e.done === 1 ? '1 other paid booking was' : `${e.done} other paid bookings were`} already cancelled.` : '';
        setDelErr(`We couldn’t complete the cancellation and refund for ${describe(e.booking)}, so your account hasn’t been deleted. Please try again later.${already}`);
      } else {
        setDelErr(code === 'auth/requires-recent-login' ? 'For security, log out and back in, then try again.' : authErrorMessage(e));
      }
      setBusy(false);
    }
  };

  return (
    <div className="wrap w780 page">
      <BackLink onClick={() => navigate('/account')}>Account</BackLink>
      <h1 className="h-page" style={{ margin: '14px 0 24px' }}>Privacy &amp; data</h1>

      <div className="card" style={{ padding: '6px 20px', marginBottom: 16 }}>
        {TOGGLES.map(([k, label, desc]) => (
          <ToggleRow key={k} label={label} desc={desc} on={extras.privacy[k]} onToggle={() => updateExtras({ privacy: { ...extras.privacy, [k]: !extras.privacy[k] } })} />
        ))}
        <p className="muted" style={{ fontSize: 13, lineHeight: 1.5, margin: '4px 0 0' }}>
          We use PostHog (EU) for anonymous visitor statistics; it doesn't use cookies. While you're logged in it only runs
          if Product analytics is on.
        </p>
        {/* TODO(content): link the real privacy policy and terms pages. */}
        <div className="row" style={{ gap: 16, padding: '14px 0', fontSize: 14 }}>
          <button className="btn-text" style={{ fontSize: 14, fontWeight: 700 }}>Privacy policy</button>
          <button className="btn-text" style={{ fontSize: 14, fontWeight: 700 }}>Terms of use</button>
        </div>
      </div>

      <div className="card card-pad row" style={{ gap: 16, marginBottom: 16 }}>
        <div style={{ flex: '1 1 240px' }}>
          <div className="label">Download your data</div>
          <div className="muted" style={{ fontSize: 14, marginTop: 2 }}>Bookings, reviews and profile as a file.</div>
        </div>
        <button className="btn btn-outline btn-sm h46 btn-bold" onClick={downloadData}>
          Request download
        </button>
        {msg && <div className="ok-msg" style={{ flexBasis: '100%' }}>{msg}</div>}
      </div>

      <div className="row" style={{ gap: 16, border: '1px solid var(--error-line)', background: 'var(--error-bg)', borderRadius: 22, padding: 20 }}>
        <div style={{ flex: '1 1 240px' }}>
          <div className="label" style={{ color: 'var(--danger)' }}>Delete account</div>
          <div style={{ color: '#6b2a1f', fontSize: 14, marginTop: 2 }}>
            Removes your profile, saved venues and reviews. Bookings in Snip are anonymised.
          </div>
        </div>
        <button className="btn btn-danger btn-sm h46" onClick={openDelete}>
          Delete account
        </button>
      </div>

      {delOpen && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setDelOpen(false)}>
          <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 420 }}>
            <h2 className="h-modal" style={{ marginBottom: 10 }}>Delete your account?</h2>
            <p className="muted" style={{ fontSize: 15, lineHeight: 1.5, margin: 0 }}>
              This can't be undone. Upcoming bookings will be cancelled and any gift card balance will be lost.
            </p>
            {check?.refunds.map(({ booking, hours, late }) => (
              <div key={booking.id} className={late ? 'banner-amber' : 'banner-teal'} style={{ marginTop: 12, padding: '12px 14px', lineHeight: 1.45 }}>
                {late
                  ? `The ${money(booking.amountPaid)} you paid for ${describe(booking)} won’t be refunded: it’s less than ${hours} hours away.`
                  : `Your ${money(booking.amountPaid)} for ${describe(booking)} will be refunded to your card.`}
              </div>
            ))}
            {check?.external.map((b) => (
              <div key={b.id} className="banner-amber" style={{ marginTop: 12, padding: '12px 14px', lineHeight: 1.45 }}>
                {describe(b)} was booked through Spot Slots. Deleting your account won’t cancel or refund it, so contact the venue first.
              </div>
            ))}
            {delErr && <div className="err">{delErr}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 22 }}>
              <button className="btn btn-outline h52 btn-bold" style={{ flex: 1, fontSize: 15 }} onClick={() => setDelOpen(false)}>
                Keep account
              </button>
              <button className="btn btn-danger h52" style={{ flex: 1, fontSize: 15 }} disabled={busy || !check} onClick={confirmDelete}>
                {busy ? 'Deleting…' : !check && !delErr ? 'Checking…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
