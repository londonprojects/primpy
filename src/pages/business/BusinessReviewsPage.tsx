import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType } from 'react';
import { useAuth } from '../../context/AuthContext';
import BusinessNav from '../../components/BusinessNav';
import { Segmented, Spinner } from '../../components/ui';
import { fetchVenueReviews, reviewAge, sortReviews, summarizeReviews, type ReviewSort } from '../../services/reviews';
import type { Review } from '../../types';

/**
 * <ReviewReply/> is built by the REVIEWS agent (src/components/ReviewReply.tsx). The glob import keeps
 * this page compiling (and showing replies read-only) if that file isn't there.
 * Expected props: { review: Review; onSaved?: (r: Review) => void }.
 */
type ReplyProps = { review: Review; onSaved?: (r: Review) => void };
const replyModules = import.meta.glob<{ default: ComponentType<ReplyProps> }>('../../components/ReviewReply.tsx');
const replyLoader = Object.values(replyModules)[0];
const ReviewReply = replyLoader ? lazy(replyLoader) : null;

const stars = (n: number) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);

export default function BusinessReviewsPage() {
  const { user } = useAuth();
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<ReviewSort>('newest');
  const [filter, setFilter] = useState<'all' | 'unanswered'>('all');

  useEffect(() => {
    if (!user) return;
    fetchVenueReviews(user.id)
      .then(setReviews)
      .catch((e) => setError(e?.message ?? 'Could not load reviews'));
  }, [user]);

  const sum = useMemo(() => summarizeReviews(reviews ?? []), [reviews]);
  const shown = sortReviews(reviews ?? [], sort).filter((r) => filter === 'all' || !r.reply);
  const unanswered = (reviews ?? []).filter((r) => !r.reply).length;
  const onSaved = (r: Review) => setReviews((prev) => prev?.map((x) => (x.id === r.id ? r : x)) ?? prev);

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      {error ? (
        <div className="banner-amber">{error}</div>
      ) : !reviews ? (
        <Spinner />
      ) : reviews.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No reviews yet</div>
          <p>After a visit, customers can leave a review. You’ll be able to reply to each one here.</p>
        </div>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="k">Average rating</div>
              <div className="v">{sum.average.toFixed(1)}</div>
              <div className="d" style={{ color: 'var(--amber-ink)' }}>{stars(Math.round(sum.average))}</div>
            </div>
            <div className="stat">
              <div className="k">Reviews</div>
              <div className="v">{sum.count}</div>
              <div className="d">{sum.verifiedCount} verified bookings</div>
            </div>
            <div className="stat">
              <div className="k">Waiting for a reply</div>
              <div className="v">{unanswered}</div>
              <div className="d">{unanswered ? 'Replies show on your public page' : 'All answered'}</div>
            </div>
          </div>
          <div className="between" style={{ marginBottom: 12 }}>
            <Segmented
              small
              options={[
                ['all', 'All'],
                ['unanswered', `Unanswered (${unanswered})`],
              ]}
              value={filter}
              onChange={setFilter}
            />
            <Segmented
              small
              options={[
                ['newest', 'Newest'],
                ['lowest', 'Lowest'],
                ['highest', 'Highest'],
              ]}
              value={sort}
              onChange={setSort}
            />
          </div>
          {shown.map((r) => (
            <div key={r.id} className="card card-pad" style={{ marginBottom: 12 }}>
              <div className="between">
                <div>
                  <strong>{r.authorName}</strong>
                  {r.verified && <span className="muted" style={{ fontSize: 13 }}> · Verified booking</span>}
                </div>
                <span className="muted" style={{ fontSize: 13 }}>{reviewAge(r.createdAt)}</span>
              </div>
              <div style={{ color: 'var(--amber-ink)', margin: '4px 0' }} aria-label={`${r.rating} out of 5`}>
                {stars(r.rating)}
                {r.treatment && <span className="muted" style={{ fontSize: 13, marginLeft: 8 }}>{r.treatment}</span>}
              </div>
              {r.text && <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>{r.text}</p>}
              <div style={{ marginTop: 12 }}>
                {ReviewReply ? (
                  <Suspense fallback={null}>
                    <ReviewReply review={r} onSaved={onSaved} />
                  </Suspense>
                ) : r.reply ? (
                  <div className="banner-teal">
                    <strong>Your reply</strong>
                    <div style={{ fontWeight: 500 }}>{r.reply.text}</div>
                  </div>
                ) : (
                  <div className="muted" style={{ fontSize: 13 }}>Replying will be available here soon.</div>
                )}
              </div>
            </div>
          ))}
          {shown.length === 0 && <div className="muted">Every review has a reply.</div>}
        </>
      )}
    </div>
  );
}
