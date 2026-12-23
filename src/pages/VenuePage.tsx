import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useVenue } from '../hooks/useVenues';
import VenueReviews from '../components/VenueReviews';
import TrustStrip from '../components/TrustStrip';
import PointsHint from '../components/PointsHint';
import { PRIMPY_COMPANY_ID, isSpotBookable, openSpotSlotsService, spotCheckoutIds } from '../services/spotSlots';
import { useUserData } from '../context/UserDataContext';
import type { Treatment, Venue } from '../types';
import { ratingText } from '../components/VenueCards';
import FloatingBar, { BarSpacer } from '../components/FloatingBar';
import Gallery from '../components/Gallery';
import { MapPlaceholder, Spinner } from '../components/ui';
import { MAPTILER_KEY, MapView } from '../components/MapView';
import { hoursOn, weekHours } from '../utils/hours';
import ClaimListingLink from '../components/ClaimListingLink';
import { bookUrl } from '../utils/booking';
import { fmtDur, money, todayISO } from '../utils/format';
import NotFoundPage from './NotFoundPage';

type Tab = 'treat' | 'reviews' | 'about' | 'map';
const TABS: [Tab, string][] = [
  ['treat', 'Treatments'],
  ['reviews', 'Reviews'],
  ['about', 'About'],
  ['map', 'Location'],
];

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
  const { venue, loading, error, movedTo } = useVenue(id);
  const { isSaved, toggleSaved } = useUserData();
  // REVIEWS agent: ?tab=reviews (from "See reviews" links) opens that tab.
  const [tab, setTab] = useState<Tab>(() => (sp.get('tab') === 'reviews' ? 'reviews' : 'treat'));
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
  if (!venue) return <NotFoundPage kind="venue" />;
  // Old link to a listing its owner has claimed: show the page at its own address.
  if (movedTo) return <Navigate to={{ pathname: `/venue/${movedTo}`, search: sp.toString() }} replace />;

  const items = venue.treatments.filter((t) => sel.includes(t.id));
  const total = items.reduce((a, t) => a + t.price, 0);
  const dur = items.reduce((a, t) => a + t.duration, 0);
  const saved = isSaved(venue.id);
  const today = hoursOn(venue, todayISO());
  const closedToday = today.closed;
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
                {closedToday ? 'Closed today' : `Open today · until ${today.close}`}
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
          {tab === 'treat' && !venue.example && <TrustStrip venue={venue} compact />}
          {tab === 'treat' && <Treatments venue={venue} sel={sel} spotCompany={spotCompany} onToggle={toggle} onBookService={bookService} />}
          {tab === 'reviews' && <VenueReviews venue={venue} />}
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
                  {/* LOYALTY (mounted by REVIEWS): card checkout pays the whole total online. */}
                  {!venue.example && <PointsHint amount={total} prepaid={!!checkoutIds} prepaidAmount={total} style={{ marginTop: 8 }} />}
                </div>
              </>
            )}
            <button className="btn btn-amber btn-block h52 btn-bold vsum-cta" disabled={!items.length || venue.example} onClick={openBook}>
              {ctaText}
            </button>
            {venue.example && <div className="vsum-note">Example venue — not bookable</div>}
            {!venue.example && <TrustStrip venue={venue} />}
            <ul className="vfacts">
              <li>
                <span className="k" style={{ color: 'var(--amber)' }}>★</span>
                <span>
                  <strong>{ratingText(venue)}</strong>{' '}
                  <button type="button" className="btn-text muted" style={{ fontSize: 14 }} onClick={() => setTab('reviews')}>
                    · {venue.totalReviews} reviews
                  </button>
                </span>
              </li>
              <li>
                <span className="k">⌖</span>
                <span>{venue.address}</span>
              </li>
              <li>
                <span className="k">◷</span>
                <span>{closedToday ? 'Closed today' : `Open today · ${today.open} – ${today.close}`}</span>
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

function About({ venue }: { venue: Venue }) {
  return (
    <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap' }}>
      <p style={{ flex: '1 1 420px', fontSize: 20, lineHeight: 1.5, margin: 0, textWrap: 'pretty' }}>
        {venue.bio ?? `${venue.name} hasn’t written a description yet.`}
      </p>
      <div className="card" style={{ flex: '1 1 280px', padding: 20, borderRadius: 20 }}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>Opening hours</div>
        {weekHours(venue).map((h, i, all) => (
          <div
            key={h.day}
            className={`sum-row${h.closed ? ' muted' : ''}`}
            style={{ padding: '8px 0', borderBottom: i < all.length - 1 ? '1px solid var(--hair)' : 0, fontSize: 15 }}
          >
            <span>{h.label}</span>
            <span>{h.closed ? 'Closed' : `${h.open} – ${h.close}`}</span>
          </div>
        ))}
      </div>
      <div style={{ flex: '1 1 100%' }}>
        <ClaimListingLink venue={venue} />
      </div>
    </div>
  );
}
