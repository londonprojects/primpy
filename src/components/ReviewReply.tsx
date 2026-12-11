import { useEffect, useMemo, useState } from 'react';
import type { Review } from '../types';
import { fetchVenueReviews, replyToReview, REPLY_TEXT_MAX, reviewAge, summarizeReviews } from '../services/reviews';
import { Stars, VerifiedLabel } from './VenueReviews';
import { Spinner } from './ui';

/**
 * Business area: the venue's reviews with a public reply box under each.
 * Self-contained — mount it anywhere the signed-in venue owner is, e.g.
 *   <ReviewReply venueId={user.id} venueName={profile.shopName} />
 * Replies are saved as `reply { text, at }` on the review (the rules let only the venue do that).
 */
export default function ReviewReply({ venueId, venueName = 'your venue' }: { venueId: string; venueName?: string }) {
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'unanswered'>('all');
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!venueId) return;
    let live = true;
    setError('');
    fetchVenueReviews(venueId)
      .then((rs) => live && setReviews(rs))
      .catch(() => live && setError('We couldn’t load your reviews.'));
    return () => {
      live = false;
    };
  }, [venueId, tries]);

  const sum = useMemo(() => summarizeReviews(reviews ?? []), [reviews]);
  const unanswered = (reviews ?? []).filter((r) => !r.reply).length;
  const list = (reviews ?? []).filter((r) => filter === 'all' || !r.reply);

  const saved = (id: string, text: string) =>
    setReviews((rs) => rs && rs.map((r) => (r.id === id ? { ...r, reply: { text, at: new Date().toISOString() } } : r)));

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
  if (!reviews.length)
    return (
      <div className="rv-empty">
        <div className="empty-title">No reviews yet</div>
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 15 }}>
          After each visit we ask your customers how it went. Their reviews will show up here for you to answer.
        </p>
      </div>
    );

  return (
    <section aria-label="Reviews">
      <div className="between" style={{ gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
        <div>
          <span style={{ fontWeight: 800, fontSize: 22 }}>{sum.average.toFixed(1)}</span> <Stars n={sum.average} size={15} />
          <span className="muted" style={{ fontSize: 14 }}>
            {' '}
            · {sum.count} review{sum.count === 1 ? '' : 's'} · {unanswered} awaiting a reply
          </span>
        </div>
        <div className="seg sm" role="group" aria-label="Filter reviews">
          <button className={filter === 'all' ? 'on' : ''} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            All
          </button>
          <button className={filter === 'unanswered' ? 'on' : ''} aria-pressed={filter === 'unanswered'} onClick={() => setFilter('unanswered')}>
            Needs reply
          </button>
        </div>
      </div>
      {list.length === 0 && <p className="muted">You’ve replied to every review. Nice.</p>}
      {list.map((r) => (
        <OwnerReviewRow key={r.id} r={r} venueName={venueName} onSaved={(t) => saved(r.id, t)} />
      ))}
    </section>
  );
}

function OwnerReviewRow({ r, venueName, onSaved }: { r: Review; venueName: string; onSaved: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(r.reply?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const open = editing || !r.reply;

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await replyToReview(r.id, text);
      onSaved(text.trim());
      setEditing(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save your reply');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rv-item" style={{ display: 'block' }}>
      <div className="between" style={{ gap: 10, alignItems: 'baseline' }}>
        <span style={{ fontWeight: 700 }}>{r.authorName}</span>
        <span className="muted" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>{reviewAge(r.createdAt)}</span>
      </div>
      <div className="rv-meta">
        <Stars n={r.rating} />
        {r.treatment && <span className="muted">· {r.treatment}</span>}
        {r.verified && <VerifiedLabel />}
      </div>
      {r.text ? <p className="rv-text">{r.text}</p> : <p className="muted" style={{ margin: '8px 0 0', fontSize: 14 }}>No written comment.</p>}
      {r.reply && !editing && (
        <div className="rv-reply">
          <div className="rv-reply-head">
            Your reply{r.reply.at && <span className="muted"> · {reviewAge(r.reply.at)}</span>}
          </div>
          <p>{r.reply.text}</p>
          <button className="btn-text" style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }} onClick={() => setEditing(true)}>
            Edit reply
          </button>
        </div>
      )}
      {open && (
        <div className="rv-reply-box">
          <label className="label" htmlFor={`reply-${r.id}`} style={{ fontSize: 14 }}>
            Public reply from {venueName}
          </label>
          <textarea
            id={`reply-${r.id}`}
            className="input"
            rows={3}
            maxLength={REPLY_TEXT_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={r.rating >= 4 ? 'Thank them, and invite them back…' : 'Thank them for the feedback and say what you’ll do about it…'}
          />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-ink btn-sm h44 btn-bold" disabled={busy || !text.trim()} onClick={save}>
              {busy ? 'Saving…' : r.reply ? 'Save reply' : 'Post reply'}
            </button>
            {editing && (
              <button className="btn btn-outline btn-sm h44" onClick={() => { setEditing(false); setText(r.reply?.text ?? ''); setErr(''); }}>
                Cancel
              </button>
            )}
            <span className="muted" style={{ fontSize: 12, marginLeft: 'auto' }}>{text.length}/{REPLY_TEXT_MAX}</span>
          </div>
          {err && <div className="err">{err}</div>}
        </div>
      )}
    </article>
  );
}
