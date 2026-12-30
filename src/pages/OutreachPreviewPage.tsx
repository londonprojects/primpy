import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';
import {
  claimOutreachPreview,
  fetchOutreachPreview,
  removeOutreachPreview,
  type OutreachPreviewResult,
} from '../services/outreach';
import { Spinner } from '../components/ui';
import { fmtDur, money } from '../utils/format';

const DAY_LABELS: [string, string][] = [
  ['monday', 'Monday'],
  ['tuesday', 'Tuesday'],
  ['wednesday', 'Wednesday'],
  ['thursday', 'Thursday'],
  ['friday', 'Friday'],
  ['saturday', 'Saturday'],
  ['sunday', 'Sunday'],
];

/** Head tags for the life of the page: never indexed, and the tokened URL never leaks as a Referer. */
function usePrivateHead() {
  useEffect(() => {
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex, nofollow, noarchive';
    const referrer = document.createElement('meta');
    referrer.name = 'referrer';
    referrer.content = 'no-referrer';
    document.head.append(robots, referrer);
    return () => {
      robots.remove();
      referrer.remove();
    };
  }, []);
}

/**
 * `/preview/op_…?token=…` — the private preview a salon was sent by email (outreach).
 * "Preview, not live": nothing here is public. "Claim this page" needs the account signed in with
 * the email the link was sent to; "remove this preview" needs only the link.
 * Unknown details from the salon's website are shown as not known, never filled in.
 */
export default function OutreachPreviewPage() {
  const { id = '' } = useParams<{ id: string }>();
  const [sp] = useSearchParams();
  const token = (sp.get('token') ?? '').trim();
  const { user, signOut } = useAuth();
  const { openAuth } = useUi();
  const navigate = useNavigate();
  usePrivateHead();

  const [state, setState] = useState<OutreachPreviewResult | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<'' | 'claim' | 'remove'>('');
  const [error, setError] = useState('');
  const [wrongEmail, setWrongEmail] = useState(false);
  // `&remove=1` (the "remove this preview" link in the outreach email) opens the confirmation straight away.
  const [confirmRemove, setConfirmRemove] = useState(sp.get('remove') === '1');
  const [removed, setRemoved] = useState(false);

  useEffect(() => {
    if (!token) {
      setState({ ok: false, reason: 'invalid-token', message: 'This preview link is missing its access code.' });
      return;
    }
    let live = true;
    fetchOutreachPreview(id, token)
      .then((r) => live && setState(r))
      .catch((e) => live && setLoadError(e instanceof Error ? e.message : 'Could not load this preview.'));
    return () => {
      live = false;
    };
  }, [id, token]);

  const runClaim = useCallback(async () => {
    setBusy('claim');
    setError('');
    setWrongEmail(false);
    try {
      await claimOutreachPreview(id, token);
      // Full reload so the account picks up its venue role; the checklist is on the dashboard.
      window.location.assign('/business/profile');
    } catch (e) {
      const code = (e as { code?: string })?.code ?? '';
      setWrongEmail(code.endsWith('permission-denied'));
      setError(e instanceof Error ? e.message : 'Could not claim this page.');
      setBusy('');
    }
  }, [id, token]);

  const onClaim = () => {
    setError('');
    if (!user) {
      openAuth({
        intent: 'signup',
        hold: state?.ok ? state.venue.name : 'your page',
        onSuccess: () => void runClaim(),
      });
      return;
    }
    void runClaim();
  };

  const switchAccount = async () => {
    await signOut();
    setWrongEmail(false);
    setError('');
    openAuth({ intent: 'signup', hold: state?.ok ? state.venue.name : 'your page', onSuccess: () => void runClaim() });
  };

  const onRemove = async () => {
    setBusy('remove');
    setError('');
    try {
      await removeOutreachPreview(id, token);
      setRemoved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove this preview.');
    } finally {
      setBusy('');
      setConfirmRemove(false);
    }
  };

  if (loadError) {
    return (
      <div className="wrap" style={{ paddingTop: 32 }}>
        <div className="error-card">
          <div className="empty-title">We couldn’t load this preview</div>
          <p>{loadError}</p>
          <button className="btn btn-ink btn-sm h44" onClick={() => window.location.reload()}>Try again</button>
        </div>
      </div>
    );
  }
  if (!state) return <Spinner />;

  if (removed || !state.ok) {
    const title = removed
      ? 'Preview removed'
      : state.ok
        ? ''
        : state.reason === 'expired'
          ? 'This preview link has expired'
          : state.reason === 'already-claimed'
            ? 'This page has been claimed'
            : 'Preview unavailable';
    const text = removed ? 'We’ve removed this preview and won’t create another one for this salon.' : state.ok ? '' : state.message;
    return (
      <div className="wrap w880 page">
        <div className="card card-pad-lg" style={{ textAlign: 'center', maxWidth: 520, margin: '24px auto' }}>
          <h1 className="h-card" style={{ marginBottom: 10 }}>{title}</h1>
          <p className="muted" style={{ marginBottom: 20 }}>{text}</p>
          {!removed && !state.ok && state.liveVenueId ? (
            <button className="btn btn-teal btn-sm h44 btn-bold" onClick={() => navigate(`/venue/${state.liveVenueId}`)}>View the live page</button>
          ) : (
            <button className="btn btn-outline btn-sm h44" onClick={() => navigate('/')}>Go to Primpy</button>
          )}
        </div>
      </div>
    );
  }

  const v = state.venue;
  const address = [v.addressLine1, v.city, v.region, v.postcode].filter(Boolean).join(', ');
  const hours = v.openingHours ?? {};
  const knownHours = DAY_LABELS.filter(([k]) => hours[k]);

  return (
    <>
      <div style={{ background: '#0f2d2a', color: '#fff', padding: '12px 16px', position: 'sticky', top: 0, zIndex: 40 }}>
        <div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ fontSize: 14, lineHeight: 1.4 }}>
            <span style={{ background: '#f5c542', color: '#1b1b1b', borderRadius: 999, padding: '2px 10px', fontWeight: 800, marginRight: 8 }}>
              Preview, not live
            </span>
            Only people with this link can see it. Nothing is public until you publish.
          </div>
          <button type="button" className="btn btn-teal btn-sm h40 btn-bold" disabled={!!busy} onClick={onClaim}>
            {busy === 'claim' ? 'Claiming…' : 'Claim this page'}
          </button>
        </div>
      </div>

      <div className="wrap w880 page">
        {error && (
          <div className="banner-amber" style={{ marginBottom: 16 }}>
            {error}
            {wrongEmail && user && (
              <div style={{ marginTop: 8 }}>
                <button className="btn btn-outline btn-sm h40" onClick={() => void switchAccount()}>
                  Use the email this was sent to ({state.emailHint})
                </button>
              </div>
            )}
          </div>
        )}

        <h1 className="display" style={{ fontWeight: 800, fontSize: 'clamp(28px,4.5vw,44px)', margin: '8px 0 6px', letterSpacing: '-.03em' }}>{v.name}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {address || 'Address not found on your website yet'}
          {v.area && !address.includes(v.area) ? ` · ${v.area}` : ''}
          {v.phone ? ` · ${v.phone}` : ''}
        </p>
        <p className="muted" style={{ fontSize: 14 }}>
          We filled this in from {v.website ? <a href={v.website} rel="noopener noreferrer nofollow" target="_blank">your website</a> : 'what we had'}.
          Anything we couldn’t find is left blank for you to add — we never guess.
        </p>

        <div className="card card-pad-lg" style={{ marginTop: 20 }}>
          <h2 className="h-card" style={{ marginTop: 0 }}>Treatments</h2>
          {v.treatments.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>We couldn’t find your treatment list. You’ll add it after claiming.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {v.treatments.map((t) => (
                <div key={t.id} className="between" style={{ gap: 12, borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>{t.name}</div>
                    {t.description && <div className="muted" style={{ fontSize: 14 }}>{t.description}</div>}
                  </div>
                  <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ fontWeight: 700 }}>{t.price != null ? money(t.price) : <span className="muted">Price to add</span>}</div>
                    <div className="muted" style={{ fontSize: 14 }}>{t.duration != null ? fmtDur(t.duration) : 'Duration to add'}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card card-pad-lg" style={{ marginTop: 16 }}>
          <h2 className="h-card" style={{ marginTop: 0 }}>Opening hours</h2>
          {knownHours.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>We couldn’t find your opening hours. You’ll add them after claiming.</p>
          ) : (
            <table style={{ borderCollapse: 'collapse', fontSize: 15 }}>
              <tbody>
                {DAY_LABELS.map(([k, label]) => (
                  <tr key={k}>
                    <td style={{ padding: '4px 16px 4px 0' }}>{label}</td>
                    <td className={hours[k] ? '' : 'muted'}>{hours[k] === 'closed' ? 'Closed' : hours[k] ? hours[k].replace('-', '–') : 'Not known'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card card-pad-lg" style={{ marginTop: 16 }}>
          <h2 className="h-card" style={{ marginTop: 0 }}>Claim this page</h2>
          <p style={{ marginTop: 0 }}>
            Sign in or sign up with <strong>{state.emailHint}</strong> (the address we emailed). No approval needed. Then check your details, add a
            photo, confirm your prices and publish when you’re ready.
          </p>
          <button type="button" className="btn btn-teal btn-sm h44 btn-bold" disabled={!!busy} onClick={onClaim}>
            {busy === 'claim' ? 'Claiming…' : 'Claim this page'}
          </button>
          <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
            This link works until {new Date(state.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.
          </p>
        </div>

        <div style={{ margin: '28px 0 40px', fontSize: 14 }}>
          {confirmRemove ? (
            <span>
              Remove this preview for good?{' '}
              <button className="btn btn-danger-soft btn-sm h40" disabled={!!busy} onClick={() => void onRemove()}>
                {busy === 'remove' ? 'Removing…' : 'Yes, remove it'}
              </button>{' '}
              <button className="btn btn-outline btn-sm h40" onClick={() => setConfirmRemove(false)}>Keep it</button>
            </span>
          ) : (
            <button type="button" className="linklike muted" style={{ background: 'none', border: 0, padding: 0, textDecoration: 'underline', cursor: 'pointer' }} onClick={() => setConfirmRemove(true)}>
              Not interested? Remove this preview
            </button>
          )}
        </div>
      </div>
    </>
  );
}
