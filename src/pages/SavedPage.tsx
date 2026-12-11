import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';
import { useUserData } from '../context/UserDataContext';
import { useVenues } from '../hooks/useVenues';
import { SlotCard } from '../components/VenueCards';
import { CardSkeleton, Empty, ExamplesNote, LoginGate, Spinner } from '../components/ui';
import type { Venue } from '../types';

function Suggestions({ venues, loading }: { venues: Venue[]; loading: boolean }) {
  if (!loading && venues.length === 0) return null;
  return (
    <section style={{ marginTop: 48 }}>
      <h2 className="h-section" style={{ marginBottom: 6 }}>Places people love</h2>
      <p className="muted" style={{ margin: '0 0 18px', fontSize: 15 }}>Tap ♥ on any of these to start your list.</p>
      {venues.some((v) => v.example) && <ExamplesNote />}
      <div className="grid-cards eq-cards">
        {loading ? [0, 1, 2].map((i) => <CardSkeleton key={i} />) : venues.map((v) => <SlotCard key={v.id} venue={v} ratingInMeta />)}
      </div>
    </section>
  );
}

export default function SavedPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { openAuth } = useUi();
  const { extras } = useUserData();
  const { venues, loading } = useVenues();
  const saved = venues.filter((v) => extras.savedVenueIds.includes(v.id));
  const count = loading ? extras.savedVenueIds.length : saved.length;
  const none = !loading && saved.length === 0;
  const suggestions = [...venues]
    .filter((v) => !extras.savedVenueIds.includes(v.id))
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 3);

  if (authLoading) return <Spinner />;

  // Signed out with nothing saved yet: explain the page, offer log in, suggest venues.
  if (!user && (none || extras.savedVenueIds.length === 0))
    return (
      <div className="wrap page">
        <LoginGate
          title="Saved"
          text="Tap ♥ on any venue to keep it here."
          perks={['Keep a shortlist of places you love', 'Your list follows you to every device', 'Get back to favourites and book in a tap']}
        />
        <Suggestions venues={suggestions} loading={loading} />
      </div>
    );

  return (
    <div className="wrap page">
      <h1 className="h-page" style={{ marginBottom: 6 }}>Saved</h1>
      <p className="muted" style={{ margin: '0 0 24px', fontSize: 16 }}>
        {count} saved · tap ♥ on any venue to add it here.
      </p>
      {!user && (
        <div className="banner-teal between" style={{ marginBottom: 24 }}>
          <span>Log in to keep your saved venues on all your devices.</span>
          <button className="btn-text" style={{ minHeight: 'var(--tap)' }} onClick={() => openAuth()}>
            Log in
          </button>
        </div>
      )}
      {none ? (
        <>
          <Empty title="No saved venues yet" text="Save places you love so they're one tap away next time." cta="Explore venues" onCta={() => navigate('/search')} />
          <Suggestions venues={suggestions} loading={false} />
        </>
      ) : (
        <>
          {!loading && saved.some((v) => v.example) && <ExamplesNote />}
          <div className="grid-cards eq-cards">
            {loading
              ? extras.savedVenueIds.map((id) => <CardSkeleton key={id} />)
              : saved.map((v) => <SlotCard key={v.id} venue={v} ratingInMeta />)}
          </div>
        </>
      )}
    </div>
  );
}
