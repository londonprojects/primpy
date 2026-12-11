import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useVenue } from '../hooks/useVenues';
import { fetchVenueReviews } from '../services/stubs';
import { PRIMPY_COMPANY_ID, isSpotBookable, openSpotSlotsService, spotCheckoutIds } from '../services/spotSlots';
import { useUserData } from '../context/UserDataContext';
import type { Review, Treatment, Venue } from '../types';
import { ratingText } from '../components/VenueCards';
import FloatingBar, { BarSpacer } from '../components/FloatingBar';
import Gallery from '../components/Gallery';
import { MapPlaceholder, Spinner } from '../components/ui';
import { MAPTILER_KEY, MapView } from '../components/MapView';
import { CLOSING_TIME } from '../config/slots';
import { bookUrl, isClosed } from '../utils/booking';
import { fmtDur, money, todayISO } from '../utils/format';
import NotFoundPage from './NotFoundPage';

type Tab = 'treat' | 'reviews' | 'about' | 'map';
const TABS: [Tab, string][] = [
  ['treat', 'Treatments'],
  ['reviews', 'Reviews'],
  ['about', 'About'],
  ['map', 'Location'],
];
const AVATARS = ['#ffd98a', '#bfe3de', '#f6c9bd', '#d8dcf5'];

/** Live height of the sticky site header, so the section tabs and sidebar stick just below it. */
function useHeaderHeight(): number {
  const [h, setH] = useState(71);
  useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>('.header');
    if (!el) return;
    const read = () => setH(Math.round(el.getBoundingClientRect().height));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return h;
}

export default function VenuePage() {
  const { id } = useParams<{ id: string }>();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const { venue, loading, error } = useVenue(id);
  const { isSaved, toggleSaved } = useUserData();
  const [tab, setTab] = useState<Tab>('treat');
  const [galOpen, setGalOpen] = useState(false);
  const [spotBooked, setSpotBooked] = useState(false);
  const headerH = useHeaderHeight();

  const spotCompany = venue && !venue.example ? PRIMPY_COMPANY_ID : '';

  useEffect(() => {
    if (!spotCompany) return;
    const onBooked = () => {
      setSpotBooked(true);
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('t');
          return next;
        },
        { replace: true },
      );
    };
    document.addEventListener('spot:booked', onBooked);
    return () => document.removeEventListener('spot:booked', onBooked);
  }, [spotCompany, setSp]);

  // Selection lives in the URL (?t=a,b) so Back from booking keeps it.
  const sel = (sp.get('t') ?? '').split(',').filter(Boolean);
  const toggle = (tid: string) => {
    const next = sel.includes(tid) ? sel.filter((x) => x !== tid) : [...sel, tid];
    const p = new URLSearchParams(sp);
    if (next.length) p.set('t', next.join(','));
    else p.delete('t');
    setSp(p, { replace: true });
  };

  if (loading) return <Spinner />;
  if (error)
    return (
      <div className="wrap" style={{ paddingTop: 32 }}>
        <div className="error-card">
          <div className="empty-title">We couldn't load this venue</div>
          <p>{error}</p>
          <button className="btn btn-ink btn-sm h44" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!venue) return <NotFoundPage />;

  const items = venue.treatments.filter((t) => sel.includes(t.id));
  const total = items.reduce((a, t) => a + t.price, 0);
  const dur = items.reduce((a, t) => a + t.duration, 0);
  const saved = isSaved(venue.id);
  const closedToday = isClosed(todayISO());
  // Every chosen treatment bookable on Spot Slots: one card checkout where each gets its own day and time.
  const checkoutIds = spotCompany ? spotCheckoutIds(items) : null;

  const bookService = (t: Treatment) => {
    if (venue.example || !spotCompany || !isSpotBookable(t)) return;
    setSpotBooked(false);
    void openSpotSlotsService(t.spotExperienceId, spotCompany);
  };

  const openBook = () => {
    if (venue.example) return;
    if (checkoutIds) {
      setSpotBooked(false);
      void openSpotSlotsService(checkoutIds, spotCompany);
    } else {
      navigate(bookUrl(venue.id, { t: sel }));
    }
  };

  const countText = `${items.length} treatment${items.length === 1 ? '' : 's'}`;
  const ctaText = checkoutIds ? 'Book & pay now' : 'Choose a time';

  return (
    <div className="venue-page" style={{ '--venue-header-h': `${headerH}px` } as CSSProperties}>
      <div className="wrap" style={{ paddingTop: 16 }}>
        <div className="photo-hero venue-hero" style={{ height: 'clamp(300px,46vw,480px)' }}>
          <img src={venue.image} alt={venue.name} />
          <div className="scrim" />
          <button className="pill-white" style={{ position: 'absolute', left: 16, top: 16 }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/search'))}>
            ← Back
          </button>
          <div style={{ position: 'absolute', right: 16, top: 16, display: 'flex', gap: 8 }}>
            <button className="pill-white" onClick={() => setGalOpen(true)}>
              {venue.photos.length} photo{venue.photos.length === 1 ? '' : 's'}
            </button>
            <button
              className="pill-white"
              title={saved ? 'Remove from saved' : 'Save'}
              aria-label={saved ? 'Remove from saved' : 'Save'}
              aria-pressed={saved}
              onClick={() => toggleSaved(venue.id)}
              style={{ width: 44, padding: 0, borderRadius: '50%', fontSize: 20, color: saved ? 'var(--heart)' : 'var(--ink)' }}
            >
              {saved ? '♥' : '♡'}
            </button>
          </div>
          <div className="hero-text">
            <div className="row" style={{ gap: 8, marginBottom: 12 }}>
              <span className="hero-pill hero-pill-rating">
                ★ {ratingText(venue)} · {venue.totalReviews} reviews
              </span>
              <span className={`hero-pill hero-pill-dark${closedToday ? ' closed' : ''}`}>
                <i aria-hidden="true" />
                {closedToday ? 'Closed today' : `Open today · until ${CLOSING_TIME}`}
              </span>
            </div>
            <h1 className="h-venue">
              {venue.name}
              {venue.example && <span className="venue-example-badge">Example</span>}
            </h1>
            <div className="venue-hero-sub">
              {venue.example && <strong>Example venue — not bookable · </strong>}
              {venue.address}
            </div>
          </div>
        </div>
      </div>

      <div className="sticky-sub venue-tabs" style={{ marginTop: 16 }}>
        <div className="wrap hscroll venue-tabs-inner" role="tablist" aria-label="Venue sections">
          {TABS.map(([tid, label]) => (
            <button key={tid} role="tab" aria-selected={tab === tid} className="venue-tab" onClick={() => setTab(tid)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="wrap venue-body">
        <div style={{ minWidth: 0 }}>
          {spotBooked && (
            <div className="banner-teal" style={{ marginBottom: 20, padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span>
                <strong>Booking confirmed!</strong> Your payment is being finalised — check your email for your booking confirmation and receipt.
              </span>
              <button className="btn-text" style={{ fontSize: 14, fontWeight: 700 }} onClick={() => setSpotBooked(false)}>
                Dismiss
              </button>
            </div>
          )}
          {tab === 'treat' && <Treatments venue={venue} sel={sel} spotCompany={spotCompany} onToggle={toggle} onBookService={bookService} />}
          {tab === 'reviews' && <Reviews venue={venue} />}
          {tab === 'about' && <About venue={venue} />}
          {tab === 'map' &&
            (MAPTILER_KEY && venue.coordinate ? (
              <MapPlaceholder style={{ height: 340 }}>
                <MapView
                  pins={[{ id: venue.id, lat: venue.coordinate.latitude, lng: venue.coordinate.longitude, label: venue.name, title: venue.address, example: venue.example, selected: true }]}
                  onPin={() => undefined}
                />
              </MapPlaceholder>
            ) : (
              <MapPlaceholder label={`map · ${venue.address}`} style={{ height: 340 }} />
            ))}
          {items.length > 0 && <BarSpacer className="fbar-narrow-only" />}
        </div>

        <aside className="venue-side" aria-label="Your selection">
          <div className="card vsum">
            <h2 className="vsum-title">Your selection</h2>
            {items.length === 0 ? (
              <div className="vsum-empty">
                <strong>Pick one or more treatments</strong>
                They’ll add up here, then choose a time.
              </div>
            ) : (
              <>
                <ul className="vsum-list">
                  {items.map((t) => (
                    <li key={t.id} className="vsum-item">
                      <div className="vsum-item-main">
                        <div className="vsum-item-name">{t.name}</div>
                        <div className="vsum-item-dur">{fmtDur(t.duration)}</div>
                      </div>
                      <span className="vsum-item-price">{t.price > 0 ? money(t.price) : '—'}</span>
                      <button type="button" className="vsum-remove" aria-label={`Remove ${t.name}`} title="Remove" onClick={() => toggle(t.id)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="vsum-totals">
                  <div className="sum-row">
                    <span className="muted">Total duration</span>
                    <span style={{ fontWeight: 600 }}>{fmtDur(dur)}</span>
                  </div>
                  <div className="sum-row total">
                    <span>Total</span>
                    <span>{money(total)}</span>
                  </div>
                </div>
              </>
            )}
            <button className="btn btn-amber btn-block h52 btn-bold vsum-cta" disabled={!items.length || venue.example} onClick={openBook}>
              {ctaText}
            </button>
            {venue.example && <div className="vsum-note">Example venue — not bookable</div>}
            <ul className="vfacts">
              <li>
                <span className="k" style={{ color: 'var(--amber)' }}>★</span>
                <span>
                  <strong>{ratingText(venue)}</strong> <span className="muted">· {venue.totalReviews} reviews</span>
                </span>
              </li>
              <li>
                <span className="k">⌖</span>
                <span>{venue.address}</span>
              </li>
              <li>
                <span className="k">◷</span>
                <span>{closedToday ? 'Closed today' : `Open today · 9:00 – ${CLOSING_TIME}`}</span>
              </li>
            </ul>
          </div>
        </aside>
      </div>

      {items.length > 0 && (
        <FloatingBar
          className="fbar-narrow-only"
          maxWidth={880}
          title={`${countText} · ${fmtDur(dur)} · ${money(total)}`}
          sub={venue.example ? 'Example venue — not bookable' : venue.name}
          cta={venue.example ? 'Not bookable' : checkoutIds ? 'Book & pay' : 'Continue'}
          disabled={venue.example}
          onCta={openBook}
        />
      )}
      {galOpen && <Gallery title={venue.name} photos={venue.photos} onClose={() => setGalOpen(false)} />}
    </div>
  );
}

function Treatments({
  venue,
  sel,
  spotCompany,
  onToggle,
  onBookService,
}: {
  venue: Venue;
  sel: string[];
  spotCompany: string;
  onToggle: (id: string) => void;
  onBookService: (t: Treatment) => void;
}) {
  const groups = useMemo(() => {
    const out: { name: string; items: Treatment[] }[] = [];
    venue.treatments.forEach((t) => {
      let g = out.find((x) => x.name === t.group);
      if (!g) out.push((g = { name: t.group, items: [] }));
      g.items.push(t);
    });
    return out;
  }, [venue]);

  if (!groups.length) return <p className="muted">This venue hasn’t listed treatments yet.</p>;

  return (
    <>
      {groups.map((g) => (
        <section key={g.name} className="tgroup">
          <h3 className="h-card">{g.name}</h3>
          <div className="tlist">
            {g.items.map((t) => {
              const on = sel.includes(t.id);
              const synced = Boolean(spotCompany && isSpotBookable(t));
              return (
                <div key={t.id} className={on ? 'trow on' : 'trow'}>
                  <button type="button" role="checkbox" aria-checked={on} className="trow-btn" onClick={() => onToggle(t.id)}>
                    <span className="trow-main">
                      <span className="trow-name">{t.name}</span>
                      {t.description && <span className="trow-desc">{t.description}</span>}
                    </span>
                    <span className="trow-meta">
                      <span className="dur">{fmtDur(t.duration)}</span>
                      <span className="price">{t.price > 0 ? money(t.price) : '—'}</span>
                    </span>
                    <span className="trow-check" aria-hidden="true">{on ? '✓' : ''}</span>
                  </button>
                  {spotCompany && (
                    <div className="trow-book">
                      <button
                        type="button"
                        className="btn btn-teal btn-sm h44 btn-bold"
                        disabled={!synced || venue.example}
                        title={!synced ? 'Online booking is not enabled for this service yet' : `Book ${t.name}`}
                        onClick={() => onBookService(t)}
                        style={{ width: '100%' }}
                      >
                        {synced ? 'Book & pay' : 'Online booking unavailable'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

function relTime(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days < 1) return 'Today';
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (days < 30) return `${Math.floor(days / 7)} week${days < 14 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function Reviews({ venue }: { venue: Venue }) {
  const reviews: Review[] = useMemo(() => fetchVenueReviews(venue.id), [venue.id]);
  const n = reviews.length;
  const dist = [5, 4, 3, 2, 1].map((stars) => ({
    stars,
    pct: n ? Math.round((reviews.filter((r) => r.rating === stars).length / n) * 100) : 0,
  }));
  const avg = (k: keyof Review['aspects']) => {
    const xs = reviews.map((r) => r.aspects[k]).filter((x) => x > 0);
    return xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : '–';
  };

  return (
    <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '1 1 260px', maxWidth: 340, padding: 24 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span className="display" style={{ fontWeight: 800, fontSize: 56, letterSpacing: '-.03em', lineHeight: 1 }}>
            {ratingText(venue)}
          </span>
          <span className="muted" style={{ fontSize: 15 }}>{venue.totalReviews} reviews</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 18 }}>
          {dist.map((d) => (
            <div key={d.stars} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
              <span style={{ width: 28, fontWeight: 700 }}>{d.stars}★</span>
              <div style={{ flex: 1, height: 8, borderRadius: 999, background: 'var(--surface)', overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${d.pct}%`, background: 'var(--amber)', borderRadius: 999 }} />
              </div>
              <span className="muted" style={{ width: 36, textAlign: 'right' }}>{d.pct}%</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 20, paddingTop: 18, borderTop: '1px solid var(--hair)' }}>
          {(
            [
              ['Cleanliness', 'clean'],
              ['Value', 'value'],
              ['Punctuality', 'punct'],
            ] as const
          ).map(([label, k]) => (
            <div key={k} className="sum-row" style={{ fontSize: 14 }}>
              <span className="muted">{label}</span>
              <span style={{ fontWeight: 700 }}>{avg(k)}</span>
            </div>
          ))}
        </div>
      </div>
      <div style={{ flex: '1 1 420px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {n === 0 && <p className="muted" style={{ margin: 0, fontSize: 15 }}>Written reviews will appear here after people visit.</p>}
        {reviews.map((r, i) => (
          <div key={r.id} style={{ padding: '20px 0', borderBottom: '1px solid var(--line)', display: 'flex', gap: 14 }}>
            <span style={{ flex: '0 0 auto', width: 42, height: 42, borderRadius: '50%', background: AVATARS[i % 4], fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {r.authorName[0]}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="between" style={{ gap: 10 }}>
                <span style={{ fontWeight: 700 }}>{r.authorName}</span>
                <span className="muted" style={{ fontSize: 13 }}>{relTime(r.createdAt)}</span>
              </div>
              <div style={{ fontSize: 13, marginTop: 2 }}>
                <span style={{ color: 'var(--amber)', letterSpacing: 1 }}>{'★★★★★'.slice(0, r.rating) + '☆☆☆☆☆'.slice(0, 5 - r.rating)}</span>{' '}
                <span className="muted">· {r.treatment}</span>
              </div>
              {r.text && <p style={{ margin: '8px 0 0', fontSize: 15, lineHeight: 1.5, textWrap: 'pretty' }}>{r.text}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function About({ venue }: { venue: Venue }) {
  return (
    <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap' }}>
      <p style={{ flex: '1 1 420px', fontSize: 20, lineHeight: 1.5, margin: 0, textWrap: 'pretty' }}>
        {venue.bio ?? `${venue.name} hasn’t written a description yet.`}
      </p>
      <div className="card" style={{ flex: '1 1 280px', padding: 20, borderRadius: 20 }}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>Opening hours</div>
        <div className="sum-row" style={{ padding: '8px 0', borderBottom: '1px solid var(--hair)', fontSize: 15 }}>
          <span>Mon – Sat</span>
          <span>9:00 – {CLOSING_TIME}</span>
        </div>
        <div className="sum-row muted" style={{ padding: '8px 0', fontSize: 15 }}>
          <span>Sunday</span>
          <span>Closed</span>
        </div>
      </div>
    </div>
  );
}
