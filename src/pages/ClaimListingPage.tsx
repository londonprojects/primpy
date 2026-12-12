import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';
import { useVenue } from '../hooks/useVenues';
import { usePageMeta } from '../hooks/usePageMeta';
import { ClaimSubmitError, claimListedVenue, isEmail, requestClaim, type ClaimRole } from '../services/supply';
import { Spinner } from '../components/ui';
import type { Venue } from '../types';

/**
 * `/claim/:id` — "Is this your business?" for venues imported by the listing API.
 *  - without a token: a short request form (create-only `venue_claim_requests` doc) for the team to verify;
 *  - with `?token=` (the link we email once approved): sign in with the same email and take over the listing.
 */
export default function ClaimListingPage() {
  const { id = '' } = useParams();
  const [sp] = useSearchParams();
  const token = (sp.get('token') ?? '').trim();
  const { venue, loading, error } = useVenue(id);
  usePageMeta(venue ? `Claim ${venue.name} — Primpy for business` : 'Claim your listing — Primpy');

  // Claim pages are personal; keep them out of search results.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  if (loading) return <Spinner />;

  return (
    <div className="wrap w880 page">
      <div style={{ maxWidth: 540, margin: '0 auto' }}>
        {error || !venue || venue.example ? (
          <Notice title="We couldn’t find this venue" text="The link may be out of date." />
        ) : token ? (
          <ClaimWithToken venue={venue} token={token} />
        ) : !venue.claimable ? (
          <Notice
            title={`${venue.name} is already managed on Primpy`}
            text="If you think that’s wrong, contact us and we’ll look into it."
            venueId={venue.id}
          />
        ) : (
          <RequestForm venue={venue} />
        )}
      </div>
    </div>
  );
}

function Notice({ title, text, venueId }: { title: string; text: string; venueId?: string }) {
  return (
    <div className="card card-pad-lg" style={{ textAlign: 'center' }}>
      <h1 className="h-card" style={{ marginBottom: 10 }}>{title}</h1>
      <p className="muted" style={{ marginBottom: 20 }}>{text}</p>
      <div className="row" style={{ gap: 10, justifyContent: 'center' }}>
        {venueId && (
          <Link className="btn btn-outline btn-sm h44" to={`/venue/${venueId}`}>
            Back to the venue
          </Link>
        )}
        <Link className="btn btn-teal btn-sm h44" to="/for-business">
          Primpy for business
        </Link>
      </div>
    </div>
  );
}

function VenueHead({ venue, title }: { venue: Venue; title: string }) {
  return (
    <div className="claim-head">
      <img src={venue.image} alt="" />
      <div>
        <div className="eyebrow" style={{ color: 'var(--teal)' }}>Primpy for business</div>
        <h1 className="display" style={{ fontWeight: 800, fontSize: 'clamp(26px,5vw,36px)', letterSpacing: '-.03em', margin: '4px 0 4px', lineHeight: 1.05 }}>
          {title}
        </h1>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>{venue.address}</p>
      </div>
    </div>
  );
}

function RequestForm({ venue }: { venue: Venue }) {
  const { user } = useAuth();
  const [name, setName] = useState(user?.displayName && user.displayName !== 'Guest' ? user.displayName : '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<ClaimRole>('owner');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentRef, setSentRef] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return setError('Enter your name.');
    if (!isEmail(email.trim())) return setError('Enter a valid email address — we’ll send your claim link there.');
    setBusy(true);
    setError('');
    try {
      const res = await requestClaim({ venueId: venue.id, venueName: venue.name, claimantName: name, claimantEmail: email, claimantPhone: phone, role, message });
      setSentRef(res.supportRef);
    } catch (err) {
      if (err instanceof ClaimSubmitError) {
        setError(`We couldn’t send your request (${err.errorCode}). Please try again or quote reference ${err.supportRef}.`);
      } else {
        setError('We couldn’t send your request. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  if (sentRef) {
    return (
      <>
        <VenueHead venue={venue} title="Thanks — we’re on it" />
        <div className="card card-pad-lg">
          <p style={{ marginTop: 0 }}>
            We’ll check that you run <strong>{venue.name}</strong> (usually with a quick call to the venue’s number) and then email{' '}
            <strong>{email.trim()}</strong> a link to take over the listing.
          </p>
          <p className="muted">
            When the link arrives, log in or sign up with that same email address. Your page stays live and bookable the whole time.
          </p>
          <p className="muted" style={{ marginBottom: 0, fontSize: 13 }}>
            Support reference: <code>{sentRef}</code>
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <VenueHead venue={venue} title={`Is ${venue.name} your business?`} />
      <p className="muted" style={{ fontSize: 15, margin: '0 0 18px' }}>
        Claim this listing to manage your treatments, prices, photos and bookings yourself. It’s free to claim, and there’s no
        extra charge for new clients.
      </p>
      <form className="card card-pad-lg" onSubmit={submit} noValidate>
        <label className="field" style={{ marginBottom: 12 }}>
          Your name
          <input className="input h50" autoComplete="name" value={name} maxLength={120} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </label>
        <label className="field" style={{ marginBottom: 12 }}>
          Work email
          <input className="input h50" type="email" autoComplete="email" value={email} maxLength={254} onChange={(e) => { setEmail(e.target.value); setError(''); }} />
        </label>
        <label className="field" style={{ marginBottom: 12 }}>
          Phone (optional)
          <input className="input h50" type="tel" autoComplete="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <fieldset className="field claim-roles" style={{ marginBottom: 12, border: 0, padding: 0 }}>
          <legend style={{ marginBottom: 6 }}>Your role</legend>
          <div className="row" style={{ gap: 8 }}>
            {(['owner', 'manager', 'staff'] as ClaimRole[]).map((r) => (
              <button type="button" key={r} className={`chip${role === r ? ' on' : ''}`} aria-pressed={role === r} onClick={() => setRole(r)}>
                {r === 'owner' ? 'Owner' : r === 'manager' ? 'Manager' : 'Staff'}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="field" style={{ marginBottom: 16 }}>
          Anything we should know? (optional)
          <textarea className="input" rows={3} value={message} maxLength={1000} onChange={(e) => setMessage(e.target.value)} style={{ padding: 12, resize: 'vertical' }} />
        </label>
        {error && <div className="err" role="alert">{error}</div>}
        <button className="btn btn-teal btn-block h54 btn-bold" disabled={busy}>
          {busy ? 'Sending…' : 'Request to claim'}
        </button>
      </form>
      <p className="muted" style={{ textAlign: 'center', fontSize: 14, marginTop: 16 }}>
        Not listed yet? <Link to="/business/signup" style={{ fontWeight: 700 }}>Create a business account</Link>
      </p>
    </>
  );
}

function ClaimWithToken({ venue, token }: { venue: Venue; token: string }) {
  const { user } = useAuth();
  const { openAuth } = useUi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await claimListedVenue(venue.id, token);
      // Reload so AuthContext picks up the new `barber` role.
      window.location.assign('/business/treatments');
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not claim this venue.');
      setBusy(false);
    }
  };

  const start = () => {
    if (!user) {
      openAuth({ intent: 'signup', hold: venue.name, onSuccess: () => void run() });
      return;
    }
    void run();
  };

  return (
    <>
      <VenueHead venue={venue} title={`Claim ${venue.name}`} />
      <div className="card card-pad-lg">
        <p style={{ marginTop: 0 }}>
          You’ve been approved to manage <strong>{venue.name}</strong> on Primpy. Claiming moves the listing, its treatments and its
          bookings to your business account.
        </p>
        <p className="muted">
          {user
            ? <>You’re logged in as <strong>{user.email}</strong>. Use the same email you gave us when you asked to claim this venue.</>
            : 'Log in or sign up with the email address you gave us when you asked to claim this venue.'}
        </p>
        {error && <div className="banner-amber" role="alert" style={{ marginBottom: 14 }}>{error}</div>}
        <button className="btn btn-teal btn-block h54 btn-bold" disabled={busy} onClick={start}>
          {busy ? 'Claiming…' : user ? `Claim ${venue.name}` : 'Log in to claim'}
        </button>
      </div>
    </>
  );
}
