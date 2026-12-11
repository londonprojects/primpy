import { useAuth } from '../../context/AuthContext';
import BusinessNav from '../../components/BusinessNav';
import ReviewReply from '../../components/ReviewReply';

/** The venue's reviews with a reply box under each (the list and replies live in REVIEWS' <ReviewReply/>). */
export default function BusinessReviewsPage() {
  const { user } = useAuth();
  return (
    <div className="wrap w880 page">
      <BusinessNav />
      <h2 className="h-card" style={{ marginBottom: 14 }}>Reviews</h2>
      {user && <ReviewReply venueId={user.id} venueName={user.displayName} />}
    </div>
  );
}
