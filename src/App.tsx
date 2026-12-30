import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import Header from './components/Header';
import TabBar from './components/TabBar';
import { useUi } from './context/UiContext';
import { useNarrow } from './hooks/useMedia';
import HomePage from './pages/HomePage';
import CategoryPage from './pages/CategoryPage';
import SearchPage from './pages/SearchPage';
import VenuePage from './pages/VenuePage';
import PreviewVenuePage from './pages/PreviewVenuePage';
import OutreachPreviewPage from './pages/OutreachPreviewPage'; // OUTREACH: /preview/op_… previews
import AdminOutreachPage from './pages/AdminOutreachPage'; // OUTREACH: CSV -> previews
import { isOutreachPreviewId } from './services/outreach';
import BookingPage from './pages/BookingPage';
import PayPage from './pages/PayPage';
import ConfirmationPage from './pages/ConfirmationPage';
import AppointmentsPage from './pages/AppointmentsPage';
import BookingDetailPage from './pages/BookingDetailPage';
import ReviewPage from './pages/ReviewPage';
import AccountPage from './pages/AccountPage';
import WalletPage from './pages/WalletPage';
import PrivacyPage from './pages/PrivacyPage';
import SavedPage from './pages/SavedPage';
import InboxPage from './pages/InboxPage';
import GiftPage from './pages/GiftPage';
import HelpPage from './pages/HelpPage';
import OnboardingPage from './pages/OnboardingPage';
import VerifyPage from './pages/VerifyPage';
import ResetPage from './pages/ResetPage';
import NotFoundPage from './pages/NotFoundPage';
import BusinessRoute from './components/BusinessRoute';
import BusinessSignupPage from './pages/business/BusinessSignupPage';
import BusinessBookingsPage from './pages/business/BusinessBookingsPage';
import BusinessTreatmentsPage from './pages/business/BusinessTreatmentsPage';
import BusinessProfilePage from './pages/business/BusinessProfilePage';
import BusinessPayoutsPage from './pages/business/BusinessPayoutsPage';
// VENUETOOLS: calendar, clients, insights, hours & time off, reviews
import BusinessCalendarPage from './pages/business/BusinessCalendarPage';
import BusinessClientsPage from './pages/business/BusinessClientsPage';
import BusinessInsightsPage from './pages/business/BusinessInsightsPage';
import BusinessHoursPage from './pages/business/BusinessHoursPage';
import BusinessReviewsPage from './pages/business/BusinessReviewsPage';
import { bookUrl } from './utils/booking';
import { loadSpotSlots, PRIMPY_COMPANY_ID } from './services/spotSlots';
import { ReferralCapture } from './hooks/useReferralCapture'; // LOYALTY agent: ?ref=CODE capture + claim
// --- SUPPLY agent: city landings, for-business, claim your listing ---
import CityPage from './pages/CityPage';
import ForBusinessPage from './pages/ForBusinessPage';
import ClaimListingPage from './pages/ClaimListingPage';
import AdminClaimsPage from './pages/AdminClaimsPage';
// --- end SUPPLY ---

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/** OUTREACH: /preview/op_… is an outreach preview (functions/outreachPreviews.js); other ids are listing-API previews. */
function PreviewRoute() {
  const { id = '' } = useParams();
  return isOutreachPreviewId(id) ? <OutreachPreviewPage /> : <PreviewVenuePage />;
}

/** /login and /register are kept for deep links; they open the auth modal. */
function AuthRoute() {
  const { openAuth } = useUi();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  useEffect(() => {
    openAuth({ onSuccess: () => navigate(from) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <Navigate to={from} replace />;
}

/** Old single-treatment booking URL → new multi-treatment one. */
function LegacyBookRedirect() {
  const { id = '', treatmentId = '' } = useParams();
  return <Navigate to={bookUrl(id, { t: [treatmentId] })} replace />;
}

export default function App() {
  const narrow = useNarrow();
  useEffect(() => {
    if (PRIMPY_COMPANY_ID) void loadSpotSlots(PRIMPY_COMPANY_ID);
  }, []);
  return (
    <div className="app">
      <ScrollToTop />
      <ReferralCapture /> {/* LOYALTY agent */}
      <Header />
      <main className="main">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/c/:category" element={<CategoryPage />} />
          {/* SUPPLY agent */}
          <Route path="/city/:slug" element={<CityPage />} />
          <Route path="/for-business" element={<ForBusinessPage />} />
          <Route path="/claim/:id" element={<ClaimListingPage />} />
          <Route path="/admin/claims" element={<AdminClaimsPage />} />
          <Route path="/admin/outreach" element={<AdminOutreachPage />} />
          {/* end SUPPLY */}
          <Route path="/search" element={<SearchPage />} />
          <Route path="/venue/:id" element={<VenuePage />} />
          <Route path="/preview/:id" element={<PreviewRoute />} />
          <Route path="/venue/:id/book" element={<BookingPage />} />
          <Route path="/venue/:id/book/:treatmentId" element={<LegacyBookRedirect />} />
          <Route path="/venue/:id/pay" element={<PayPage />} />
          <Route path="/booked/:id" element={<ConfirmationPage />} />
          <Route path="/appointments" element={<AppointmentsPage />} />
          <Route path="/booking/:id" element={<BookingDetailPage />} />
          <Route path="/review/:id" element={<ReviewPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/account/payments" element={<WalletPage />} />
          <Route path="/account/privacy" element={<PrivacyPage />} />
          <Route path="/saved" element={<SavedPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/gift" element={<GiftPage />} />
          <Route path="/help" element={<HelpPage />} />
          <Route path="/onboard" element={<OnboardingPage />} />
          <Route path="/verify" element={<VerifyPage />} />
          <Route path="/reset" element={<ResetPage />} />
          <Route path="/login" element={<AuthRoute />} />
          <Route path="/register" element={<AuthRoute />} />

          {/* Business (venue) side */}
          <Route path="/business/signup" element={<BusinessSignupPage />} />
          <Route path="/business" element={<Navigate to="/business/calendar" replace />} /> {/* VENUETOOLS: was /business/bookings */}
          <Route path="/business/bookings" element={<BusinessRoute><BusinessBookingsPage /></BusinessRoute>} />
          <Route path="/business/treatments" element={<BusinessRoute><BusinessTreatmentsPage /></BusinessRoute>} />
          <Route path="/business/profile" element={<BusinessRoute><BusinessProfilePage /></BusinessRoute>} />
          <Route path="/business/payouts" element={<BusinessRoute><BusinessPayoutsPage /></BusinessRoute>} />
          {/* VENUETOOLS */}
          <Route path="/business/calendar" element={<BusinessRoute><BusinessCalendarPage /></BusinessRoute>} />
          <Route path="/business/clients" element={<BusinessRoute><BusinessClientsPage /></BusinessRoute>} />
          <Route path="/business/insights" element={<BusinessRoute><BusinessInsightsPage /></BusinessRoute>} />
          <Route path="/business/hours" element={<BusinessRoute><BusinessHoursPage /></BusinessRoute>} />
          <Route path="/business/reviews" element={<BusinessRoute><BusinessReviewsPage /></BusinessRoute>} />
          {/* /VENUETOOLS */}

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
      {narrow && <TabBar />}
    </div>
  );
}
