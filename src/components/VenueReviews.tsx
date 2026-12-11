import { useEffect, useMemo, useState } from 'react';
import type { Review, Venue } from '../types';
import { fetchVenueReviews, reviewAge, sortReviews, summarizeReviews, type ReviewSort } from '../services/reviews';
import { ratingText } from './VenueCards';
import { Spinner } from './ui';

const AVATARS = ['#ffd98a', '#bfe3de', '#f6c9bd', '#d8dcf5'];
const ASPECTS: [keyof Review['aspects'], string][] = [
  ['clean', 'Cleanliness'],
  ['value', 'Value for money'],
  ['punct', 'Punctuality'],
];
const SORTS: [ReviewSort, string][] = [
  ['newest', 'Newest'],
  ['highest', 'Highest'],
  ['lowest', 'Lowest'],
];
const PAGE = 10;

export function Stars({ n, size = 13 }: { n: number; size?: number }) {
  const r = Math.max(0, Math.min(5, Math.round(n)));
  return (
    <span style={{ color: 'var(--amber)', letterSpacing: 1, fontSize: size }} aria-label={`${r} out of 5 stars`} role="img">
      {'★★★★★'.slice(0, r)}
      <span style={{ color: '#dfe4e2' }}>{'★★★★★'.slice(0, 5 - r)}</span>
    </span>
  );
}

export function VerifiedLabel() {
  return (
    <span className="rv-verified" title="Written by a customer after a Primpy booking at this venue">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
      Verified booking
    </span>
  );
}

export function ReviewItem({ r, i, venueName }: { r: Review; i: number; venueName: string }) {
  return (
    <article className="rv-item">
      <span className="rv-avatar" style={{ background: AVATARS[i % 4] }} aria-hidden="true">
        {r.authorName[0]?.toUpperCase() ?? '?'}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="between" style={{ gap: 10, alignItems: 'baseline' }}>
          <span style={{ fontWeight: 700 }}>{r.authorName}</span>
          <span className="muted" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>{reviewAge(r.createdAt)}</span>
        </div>
        <div className="rv-meta">
          <Stars n={r.rating} />
          {r.treatment && <span className="muted">· {r.treatment}</span>}
          {r.verified && <VerifiedLabel />}
        </div>
        {r.text && <p className="rv-text">{r.text}</p>}
        {r.reply && (
          <div className="rv-reply">
            <div className="rv-reply-head">
              Reply from {venueName}
              {r.reply.at && <span className="muted"> · {reviewAge(r.reply.at)}</span>}
            </div>
            <p>{r.reply.text}</p>
          </div>
        )}
      </div>
    </article>
  );
}

/** Venue page "Reviews" tab: summary, rating distribution, aspect bars, sortable list. */
export default function VenueReviews({ venue }: { venue: Venue }) {
  const [reviews, setReviews] = useState<Review[] | null>(venue.example ? [] : null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<ReviewSort>('newest');
  const [shown, setShown] = useState(PAGE);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (venue.example) return;
    let live = true;
    setError('');
    fetchVenueReviews(venue.id)
      .then((rs) => live && setReviews(rs))
      .catch(() => live && setError('We couldn’t load reviews right now.'));
    return () => {
      live = false;
    };
  }, [venue.id, venue.example, tries]);

  const sum = useMemo(() => summarizeReviews(reviews ?? []), [reviews]);
  const sorted = useMemo(() => sortReviews(reviews ?? [], sort), [reviews, sort]);

  if (error)
    return (
      <div className="error-card">
        <div className="empty-title">{error}</div>
        <button className="btn btn-ink btn-sm h44" onClick={() => setTries((t) => t + 1)}>
          Try again
        </button>
      </div>
    );
  if (!reviews) return <Spinner />;

  // The venue doc's summary (kept by a Cloud Function) covers every review; the list holds what loaded.
  const total = Math.max(venue.totalReviews, sum.count);
  // Prefer the venue doc's average (covers every review) unless it's missing or behind the list.
  const avg = venue.rating > 0 && venue.totalReviews >= sum.count ? ratingText(venue) : sum.average.toFixed(1);

  if (sum.count === 0)
    return (
      <div className="rv-empty">
        <div className="rv-empty-stars" aria-hidden="true">★★★★★</div>
        <div className="empty-title">No reviews yet — be the first after your visit</div>
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 15 }}>
          {venue.example
            ? 'This is an example venue, so it has no real reviews.'
            : 'Only customers who booked through Primpy can review, once their appointment has happened.'}
        </p>
      </div>
    );

  return (
    <div className="rv-wrap">
      <div className="card rv-summary">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span className="display" style={{ fontWeight: 800, fontSize: 56, letterSpacing: '-.03em', lineHeight: 1 }}>{avg}</span>
          <span className="muted" style={{ fontSize: 15 }}>
            {total} review{total === 1 ? '' : 's'}
          </span>
        </div>
        <Stars n={Number(avg)} size={18} />
        {sum.verifiedCount > 0 && (
          <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            {sum.verifiedCount === sum.count ? 'All' : sum.verifiedCount} from verified bookings
          </div>
        )}
        <div className="rv-bars" aria-label="Rating distribution">
          {sum.dist.map((d) => (
            <div key={d.stars} className="rv-bar-row">
              <span style={{ width: 28, fontWeight: 700 }}>{d.stars}★</span>
              <div className="rv-bar" role="img" aria-label={`${d.count} ${d.stars}-star review${d.count === 1 ? '' : 's'}`}>
                <div style={{ width: `${d.pct}%`, background: 'var(--amber)' }} />
              </div>
              <span className="muted" style={{ width: 36, textAlign: 'right' }}>{d.count}</span>
            </div>
          ))}
        </div>
        {ASPECTS.some(([k]) => sum.aspects[k] != null) && (
          <div className="rv-bars rv-aspects">
            {ASPECTS.map(([k, label]) => {
              const v = sum.aspects[k];
              return (
                <div key={k}>
                  <div className="sum-row" style={{ fontSize: 14, marginBottom: 6 }}>
                    <span className="muted">{label}</span>
                    <span style={{ fontWeight: 700 }}>{v == null ? '–' : v.toFixed(1)}</span>
                  </div>
                  <div className="rv-bar" role="img" aria-label={`${label}: ${v == null ? 'not rated' : `${v.toFixed(1)} out of 5`}`}>
                    <div style={{ width: `${v == null ? 0 : (v / 5) * 100}%`, background: 'var(--teal)' }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div style={{ flex: '1 1 420px', minWidth: 0 }}>
        <div className="between" style={{ gap: 12, marginBottom: 4 }}>
          <span className="muted" style={{ fontSize: 14 }}>
            Showing {Math.min(shown, sorted.length)} of {sorted.length}
          </span>
          <div className="seg sm" role="group" aria-label="Sort reviews">
            {SORTS.map(([k, label]) => (
              <button key={k} className={sort === k ? 'on' : ''} aria-pressed={sort === k} onClick={() => setSort(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {sorted.slice(0, shown).map((r, i) => (
          <ReviewItem key={r.id} r={r} i={i} venueName={venue.name} />
        ))}
        {shown < sorted.length && (
          <button className="btn btn-outline btn-sm h44" style={{ marginTop: 16 }} onClick={() => setShown((s) => s + PAGE)}>
            Show more reviews
          </button>
        )}
      </div>
    </div>
  );
}
