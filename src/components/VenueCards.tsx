import { useNavigate } from 'react-router-dom';
import type { Venue } from '../types';
import { categoryById } from '../config/categories';
import { fromPrice } from '../services/venues';
import { useUserData } from '../context/UserDataContext';
import { bookUrl, slotsLeftToday } from '../utils/booking';
import { money, todayISO } from '../utils/format';

export const ratingText = (v: Venue) => (v.rating ? v.rating.toFixed(1) : 'New');
export const fromText = (v: Venue) => {
  const p = fromPrice(v);
  return p ? money(p) : '—';
};
export const catText = (v: Venue) => v.categories.map((c) => categoryById(c)?.name ?? c).join(', ');

export function Heart({ venueId, size = 36 }: { venueId: string; size?: number }) {
  const { isSaved, toggleSaved } = useUserData();
  const on = isSaved(venueId);
  // The visible circle stays `size`; the button itself is a ≥44px tap target centred on it.
  const hit = Math.max(44, size);
  const inset = 12 - (hit - size) / 2;
  return (
    <button
      className="heart heart-hit"
      title={on ? 'Remove from saved' : 'Save'}
      aria-label={on ? 'Remove from saved' : 'Save'}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        toggleSaved(venueId);
      }}
      style={{ width: hit, height: hit, right: inset, top: inset, fontSize: size >= 40 ? 20 : 18, color: on ? 'var(--heart)' : 'var(--ink)' }}
    >
      <span className="heart-dot" style={{ width: size, height: size }}>{on ? '♥' : '♡'}</span>
    </button>
  );
}

/** Venue name on one line (ellipsis, full name on hover) with the Example badge kept visible. */
export function VenueName({ venue: v, className, style }: { venue: Venue; className?: string; style?: React.CSSProperties }) {
  return (
    <span className={`vname${className ? ` ${className}` : ''}`} style={style} title={v.name}>
      <span className="vname-text">{v.name}</span>
      {v.example && <ExampleBadge />}
    </span>
  );
}

/** Label for built-in example venues. */
export function ExampleBadge() {
  return (
    <span style={{ marginLeft: 8, verticalAlign: 'middle', flex: '0 0 auto', whiteSpace: 'nowrap', background: 'var(--amber)', color: 'var(--ink)', borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>
      Example
    </span>
  );
}

/** Today's next free times; tapping one jumps straight to booking with the first treatment. */
export function QuickSlots({ venue, pillStyle }: { venue: Venue; pillStyle?: React.CSSProperties }) {
  const navigate = useNavigate();
  // Examples can't be booked; pages show one banner for that instead of a line per card.
  if (venue.example) return null;
  const first = venue.treatments[0];
  const slots = first ? slotsLeftToday() : [];
  if (!slots.length) return <span className="none">No times left today</span>;
  return (
    <>
      {slots.map((t) => (
        <button
          key={t}
          className="slot-pill"
          style={pillStyle}
          onClick={() => navigate(bookUrl(venue.id, { t: [first.id], d: todayISO(), time: t }))}
        >
          {t}
        </button>
      ))}
    </>
  );
}

/** Image card with time pills — Home "Available today", Category and Saved. */
export function SlotCard({
  venue: v,
  width,
  imgHeight = 180,
  heart = true,
  ratingInMeta = false,
}: {
  venue: Venue;
  width?: number;
  imgHeight?: number;
  heart?: boolean;
  ratingInMeta?: boolean;
}) {
  const navigate = useNavigate();
  return (
    <div className="vcard" style={width ? { flex: '0 0 auto', width } : undefined}>
      <div style={{ position: 'relative' }}>
        <button className="vcard-open" onClick={() => navigate(`/venue/${v.id}`)}>
          <div className="vcard-img" style={{ height: imgHeight }}>
            <img src={v.image} alt={v.name} loading="lazy" />
            {!ratingInMeta && (
              <span className="badge-white" style={{ position: 'absolute', left: 12, top: 12 }}>
                ★ {ratingText(v)}
              </span>
            )}
          </div>
          <div className="vcard-body">
            <VenueName venue={v} className="vcard-name" />
            <div className="vcard-meta">
              {ratingInMeta && <>★ {ratingText(v)} · </>}
              {v.area} · from {fromText(v)}
            </div>
          </div>
        </button>
        {heart && <Heart venueId={v.id} />}
      </div>
      {/* Examples can't be booked, so they get no empty time-slot band. */}
      {!v.example && (
        <div className="vcard-slots">
          <QuickSlots venue={v} />
        </div>
      )}
    </div>
  );
}

/** Square photo card — Home "Top rated in London". */
export function TopCard({ venue: v }: { venue: Venue }) {
  const navigate = useNavigate();
  const open = () => navigate(`/venue/${v.id}`);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ aspectRatio: '1 / 1', borderRadius: 22, overflow: 'hidden', background: 'var(--surface)', width: '100%', position: 'relative' }}>
        <button onClick={open} style={{ border: 0, padding: 0, width: '100%', height: '100%', background: 'none' }} aria-label={v.name}>
          <img src={v.image} alt={v.name} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        </button>
        <span style={{ position: 'absolute', left: 12, bottom: 12, background: 'var(--ink)', color: '#fff', borderRadius: 999, padding: '6px 12px', fontSize: 13, fontWeight: 600 }}>
          from {fromText(v)}
        </span>
        <Heart venueId={v.id} size={40} />
      </div>
      <button onClick={open} style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'var(--ink)' }}>
        <div className="between" style={{ gap: 10, flexWrap: 'nowrap' }}>
          <VenueName venue={v} style={{ fontWeight: 700, fontSize: 17 }} />
          <span style={{ fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' }}>★ {ratingText(v)}</span>
        </div>
        <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>
          {v.area}
          {v.categories.length ? ` · ${catText(v)}` : ''}
        </div>
      </button>
    </div>
  );
}

/** Horizontal result row — Search. */
export function ResultRow({ venue: v }: { venue: Venue }) {
  const navigate = useNavigate();
  const open = () => navigate(`/venue/${v.id}`);
  const top = v.treatments
    .slice(0, 3)
    .map((t) => `${t.name} ${money(t.price)}`)
    .join(' · ');
  return (
    <div className="rrow">
      <button onClick={open} className="rrow-img" aria-label={v.name}>
        <img src={v.image} alt={v.name} loading="lazy" />
      </button>
      <div className="rrow-body">
        <div className="rrow-head">
          <button onClick={open} className="rrow-name">
            <VenueName venue={v} />
          </button>
          <span className="rrow-rating">
            ★ {ratingText(v)} <span className="rrow-count">({v.totalReviews})</span>
          </span>
        </div>
        <div className="muted rrow-addr">
          <span className="rrow-addr-rating">★ {ratingText(v)} · </span>
          {v.address}
        </div>
        {top && <div className="rrow-top">{top}</div>}
        {!v.example && (
          <div className="rrow-slots">
            <QuickSlots venue={v} pillStyle={{ height: 38, padding: '0 14px' }} />
          </div>
        )}
      </div>
    </div>
  );
}
