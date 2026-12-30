import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { fetchOwnVenueDoc, publishVenue, updateOwnVenue } from '../services/outreach';
import { publishChecklist, unpricedTreatments } from '../utils/publishChecklist';
import { fileToAvatarDataUrl } from '../utils/files';

type Doc = Record<string, unknown>;

/**
 * OUTREACH: after a salon claims its preview the venue stays unpublished (publishState 'draft').
 * This card walks them through check details, add a photo, confirm prices, then Publish
 * (primpy_publishVenue re-checks the same list). Renders nothing for any other venue.
 */
export default function PublishChecklist() {
  const { user, resendVerification } = useAuth();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [needsVerify, setNeedsVerify] = useState(false);
  const [sent, setSent] = useState(false);
  const [justPublished, setJustPublished] = useState(false);

  const load = useCallback(() => {
    if (!user) return;
    fetchOwnVenueDoc(user.id).then(setDoc).catch(() => setDoc(null));
  }, [user]);
  useEffect(load, [load]);

  if (!user || !doc) return null;
  const c = publishChecklist(doc);
  if (justPublished) {
    return (
      <div className="banner-teal" style={{ margin: '0 0 18px' }}>
        You’re live. <Link to={`/venue/${user.id}`}>See your public page</Link>
      </div>
    );
  }
  if (doc.publishState !== 'draft' || c.published) return null;

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy('');
    }
  };

  const onPhoto = (f: File | undefined) =>
    f && act('photo', async () => updateOwnVenue(user.id, { barberLogoDataUrl: await fileToAvatarDataUrl(f, 640) }));

  const onPublish = () =>
    act('publish', async () => {
      try {
        await publishVenue();
        setJustPublished(true);
      } catch (e) {
        if (/verify your email/i.test(e instanceof Error ? e.message : '')) setNeedsVerify(true);
        throw e;
      }
    });

  const unpriced = unpricedTreatments(doc);
  const tick = (ok: boolean) => (
    <span aria-hidden style={{ display: 'inline-flex', width: 24, height: 24, borderRadius: '50%', alignItems: 'center', justifyContent: 'center', background: ok ? 'var(--teal)' : 'var(--line)', color: '#fff', fontSize: 14, flex: '0 0 auto' }}>
      {ok ? '✓' : ''}
    </span>
  );
  const row = { display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 0', borderTop: '1px solid var(--line)' } as const;

  return (
    <div className="card card-pad-lg" style={{ marginBottom: 18, borderColor: 'var(--teal)' }}>
      <h2 className="h-card" style={{ marginTop: 0 }}>Your page isn’t live yet</h2>
      <p className="muted" style={{ marginTop: 0 }}>Nothing is public until you publish. Four steps:</p>

      <div style={row}>
        {tick(c.steps.details)}
        <div style={{ flex: 1 }}>
          <strong>Check your details</strong>
          <div className="muted" style={{ fontSize: 14 }}>
            {String(doc.shopName || 'No name yet')} · {[doc.barberAddressLine1, doc.barberAddressCity, doc.postcode].filter(Boolean).join(', ') || 'no address yet'}
          </div>
          {!c.steps.details && (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <Link to="/business/profile" className="btn btn-outline btn-sm h40">Edit details</Link>
              <Link to="/business/hours" className="btn btn-outline btn-sm h40">Edit hours</Link>
              <button
                className="btn btn-teal btn-sm h40"
                disabled={!!busy || !doc.shopName || !doc.barberAddressLine1}
                onClick={() => act('details', () => updateOwnVenue(user.id, { detailsConfirmedAt: new Date().toISOString() }))}
              >
                These are correct
              </button>
            </div>
          )}
        </div>
      </div>

      <div style={row}>
        {tick(c.steps.photo)}
        <div style={{ flex: 1 }}>
          <strong>Add a photo</strong>
          <div className="muted" style={{ fontSize: 14 }}>Your salon, your work or your logo.</div>
          <label className="btn btn-outline btn-sm h40" style={{ marginTop: 8, cursor: 'pointer' }}>
            {busy === 'photo' ? 'Uploading…' : c.steps.photo ? 'Change photo' : 'Choose a photo'}
            <input type="file" accept="image/*" hidden onChange={(e) => onPhoto(e.target.files?.[0])} />
          </label>
        </div>
      </div>

      <div style={row}>
        {tick(c.steps.prices)}
        <div style={{ flex: 1 }}>
          <strong>Confirm your prices</strong>
          <div className="muted" style={{ fontSize: 14 }}>
            {unpriced.length
              ? `Add a price and duration for: ${unpriced.slice(0, 5).join(', ')}${unpriced.length > 5 ? ` and ${unpriced.length - 5} more` : ''}.`
              : c.pricedTreatments
                ? 'Every treatment has a price and duration.'
                : 'Add at least one treatment with its price and duration.'}
          </div>
          {!c.steps.prices && (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <Link to="/business/treatments" className="btn btn-outline btn-sm h40">Edit treatments</Link>
              <button
                className="btn btn-teal btn-sm h40"
                disabled={!!busy || !c.pricedTreatments}
                onClick={() => act('prices', () => updateOwnVenue(user.id, { pricesConfirmedAt: new Date().toISOString() }))}
              >
                Prices are correct
              </button>
            </div>
          )}
        </div>
      </div>

      <div style={row}>
        {tick(false)}
        <div style={{ flex: 1 }}>
          <strong>Publish</strong>
          <div className="muted" style={{ fontSize: 14 }}>Your page appears on Primpy and customers can book.</div>
          <button className="btn btn-teal btn-sm h44 btn-bold" style={{ marginTop: 8 }} disabled={!c.canPublish || !!busy} onClick={() => void onPublish()}>
            {busy === 'publish' ? 'Publishing…' : 'Publish'}
          </button>
          {needsVerify && (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button className="btn btn-outline btn-sm h40" disabled={sent} onClick={() => void resendVerification().then(() => setSent(true))}>
                {sent ? 'Sent — check your inbox' : 'Resend verification email'}
              </button>
            </div>
          )}
        </div>
      </div>
      {error && <div className="err">{error}</div>}
    </div>
  );
}
