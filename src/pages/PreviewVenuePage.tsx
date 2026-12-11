import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';
import { claimVenuePreview, fetchVenuePreview, type VenuePreviewResult } from '../services/business';
import type { Treatment, Venue } from '../types';
import { Spinner } from '../components/ui';
import Gallery from '../components/Gallery';
import FloatingBar, { BarSpacer } from '../components/FloatingBar';
import { fmtDur, money } from '../utils/format';

/**
 * Private staging preview for an unclaimed venue (`/preview/:id?token=...`).
 * Lets a prospect inspect their real Primpy page, select treatments, and
 * claim ownership in one click without creating a Firebase Auth user up front.
 */
export default function PreviewVenuePage() {
  const { id = '' } = useParams<{ id: string }>();
  const [sp] = useSearchParams();
  const token = (sp.get('token') ?? '').trim();
  const { user } = useAuth();
  const { openAuth } = useUi();
  const navigate = useNavigate();

  const [state, setState] = useState<VenuePreviewResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [galOpen, setGalOpen] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [demoNotice, setDemoNotice] = useState(false);

  // Never let search engines index unclaimed preview links.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    if (!id || !token) {
      setState({ ok: false, reason: 'invalid-token', message: 'This preview link is missing its access token.' });
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError('');
    fetchVenuePreview(id, token)
      .then((res) => {
        if (active) setState(res);
      })
      .catch((e) => {
        if (active) setLoadError(e instanceof Error ? e.message : 'Could not load preview.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id, token]);

  const runClaim = useCallback(async () => {
    if (!id || !token) return;
    setClaiming(true);
    setClaimError('');
    try {
      await claimVenuePreview(id, token);
      // Reload so AuthContext refreshes the newly upgraded `barber` role cleanly.
      window.location.assign('/business/treatments');
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : 'Could not claim this venue.');
      setClaiming(false);
    }
  }, [id, token]);

  const handleClaimClick = () => {
    setClaimError('');
    if (!user) {
      openAuth({
        intent: 'signup',
        hold: state?.ok ? state.venue.name : 'your venue preview',
        onSuccess: () => {
          void runClaim();
        },
      });
      return;
    }
    void runClaim();
  };

  const toggle = (tid: string) => {
    setSelectedIds((prev) => (prev.includes(tid) ? prev.filter((x) => x !== tid) : [...prev, tid]));
    setDemoNotice(false);
  };

  const venue: Venue | null = state?.ok ? state.venue : null;
  const groups = useMemo(() => {
    if (!venue) return [];
    const by = new Map<string, Treatment[]>();
    for (const t of venue.treatments) {
      const g = t.group || 'Treatments';
      by.set(g, [...(by.get(g) ?? []), t]);
    }
    return Array.from(by.entries()).map(([name, items]) => ({ name, items }));
  }, [venue]);

  if (loading) return <Spinner />;

  if (loadError) {
    return (
      <div className="wrap" style={{ paddingTop: 32 }}>
        <div className="error-card">
          <div className="empty-title">We couldn’t load this preview</div>
          <p>{loadError}</p>
          <button className="btn btn-ink btn-sm h44" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!state || !state.ok) {
    return (
      <div className="wrap w880 page">
        <div className="card card-pad-lg" style={{ textAlign: 'center', maxWidth: 520, margin: '24px auto' }}>
          <h1 className="h-card" style={{ marginBottom: 10 }}>
            {state?.reason === 'already-claimed'
              ? 'This venue is already live'
              : state?.reason === 'expired'
                ? 'This preview link has expired'
                : 'Preview unavailable'}
          </h1>
          <p className="muted" style={{ marginBottom: 20 }}>
            {state?.message || 'This preview link is not valid.'}
          </p>
          {state?.reason === 'already-claimed' && state.claimedVenueId ? (
            <button className="btn btn-teal btn-sm h44 btn-bold" onClick={() => navigate(`/venue/${state.claimedVenueId}`)}>
              View live venue page
            </button>
          ) : (
            <button className="btn btn-outline btn-sm h44" onClick={() => navigate('/')}>
              Back to Primpy
            </button>
          )}
        </div>
      </div>
    );
  }

  const v = state.venue;
  const selected = v.treatments.filter((t) => selectedIds.includes(t.id));
  const total = selected.reduce((sum, t) => sum + t.price, 0);
  const dur = selected.reduce((sum, t) => sum + t.duration, 0);

  return (
    <>
      {/* Sticky Private Preview Banner */}
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          background: '#0f2d2a',
          color: '#fff',
          padding: '12px 16px',
          borderBottom: '1px solid rgba(255,255,255,.12)',
        }}
      >
        <div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ fontSize: 14, lineHeight: 1.4 }}>
            <strong>Private preview for {v.name}</strong> — not visible to the public yet. Claim it to edit treatments and go live.
          </div>
          <button
            type="button"
            className="btn btn-teal btn-sm h40 btn-bold"
            disabled={claiming}
            onClick={handleClaimClick}
          >
            {claiming ? 'Claiming…' : 'Claim & go live'}
          </button>
        </div>
      </div>

      <div className="wrap" style={{ paddingTop: 16 }}>
        {claimError && (
          <div className="banner-amber" style={{ marginBottom: 16 }}>
            {claimError}
          </div>
        )}

        <div className="photo-hero" style={{ height: 'clamp(280px,42vw,440px)' }}>
          <img src={v.image} alt={v.name} />
          <div className="scrim" style={{ background: 'linear-gradient(to top,rgba(8,14,12,.78) 0%,rgba(8,14,12,0) 55%)' }} />
          <div style={{ position: 'absolute', right: 16, top: 16 }}>
            <button className="pill-white" onClick={() => setGalOpen(true)}>
              {v.photos.length} photo{v.photos.length === 1 ? '' : 's'}
            </button>
          </div>
          <div style={{ position: 'absolute', left: 20, right: 20, bottom: 20, color: '#fff' }}>
            <h1 className="display" style={{ fontWeight: 800, fontSize: 'clamp(26px,4.5vw,44px)', margin: '0 0 6px', letterSpacing: '-.03em' }}>
              {v.name}
            </h1>
            <div style={{ fontSize: 15, opacity: 0.92 }}>{v.address}</div>
          </div>
        </div>

        {v.bio && (
          <p style={{ fontSize: 17, lineHeight: 1.55, margin: '20px 0 0', maxWidth: 720 }}>
            {v.bio}
          </p>
        )}

        <div style={{ marginTop: 28 }}>
          {groups.length === 0 ? (
            <div className="card card-pad-lg">
              <p className="muted" style={{ margin: 0 }}>
                No treatments have been added to this preview yet — claim your page to add your treatment menu.
              </p>
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.name} style={{ marginBottom: 32 }}>
                <h2 className="h-card" style={{ marginBottom: 14 }}>{g.name}</h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,280px),1fr))', gap: 12 }}>
                  {g.items.map((t) => {
                    const on = selectedIds.includes(t.id);
                    return (
                      <div
                        key={t.id}
                        style={{
                          textAlign: 'left',
                          background: on ? 'var(--teal-soft)' : '#fff',
                          border: `2px solid ${on ? 'var(--teal)' : 'var(--line)'}`,
                          borderRadius: 20,
                          padding: 18,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          color: 'var(--ink)',
                          minHeight: 150,
                        }}
                      >
                        <button
                          type="button"
                          aria-pressed={on}
                          onClick={() => toggle(t.id)}
                          style={{
                            textAlign: 'left',
                            background: 'transparent',
                            border: 0,
                            padding: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                            color: 'inherit',
                            cursor: 'pointer',
                            flex: 1,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', width: '100%' }}>
                            <span style={{ fontWeight: 700, fontSize: 17 }}>{t.name}</span>
                            <span
                              style={{
                                flex: '0 0 auto',
                                width: 28,
                                height: 28,
                                borderRadius: '50%',
                                border: `2px solid ${on ? 'var(--teal)' : 'var(--line)'}`,
                                background: on ? 'var(--teal)' : '#fff',
                                color: '#fff',
                                fontSize: 15,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {on ? '✓' : ''}
                            </span>
                          </div>
                          {t.description && <span className="muted" style={{ fontSize: 14, lineHeight: 1.4 }}>{t.description}</span>}
                          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', marginTop: 'auto', fontSize: 15 }}>
                            <span className="muted">{fmtDur(t.duration)}</span>
                            <span style={{ fontWeight: 700 }}>{t.price > 0 ? money(t.price) : '—'}</span>
                          </div>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {demoNotice && (
          <div className="card card-pad-lg" style={{ marginBottom: 24, borderColor: 'var(--teal)' }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>This is a private preview</div>
            <p className="muted" style={{ margin: '0 0 12px', fontSize: 14 }}>
              Once you claim this page, customers can pick a date &amp; time and pay online right here. You can connect Stripe to withdraw anytime.
            </p>
            <button type="button" className="btn btn-teal btn-sm h44 btn-bold" disabled={claiming} onClick={handleClaimClick}>
              {claiming ? 'Claiming…' : 'Claim & go live'}
            </button>
          </div>
        )}
      </div>

      {selected.length > 0 && (
        <>
          <BarSpacer />
          <FloatingBar
            title={total > 0 ? money(total) : 'Preview'}
            sub={`${selected.length} treatment${selected.length === 1 ? '' : 's'} · ${fmtDur(dur)}`}
            cta="Preview checkout"
            onCta={() => setDemoNotice(true)}
          />
        </>
      )}

      {galOpen && <Gallery photos={v.photos} title={v.name} onClose={() => setGalOpen(false)} />}
    </>
  );
}
