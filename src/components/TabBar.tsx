import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';

type TabKey = 'explore' | 'search' | 'bookings' | 'account' | null;

/**
 * Which tab owns a route. Venue pages and the booking flow (/venue/*, /booked/*)
 * belong to no tab, so nothing is highlighted there.
 */
function activeTab(pathname: string): TabKey {
  const p = pathname.replace(/\/+$/, '') || '/';
  const under = (base: string) => p === base || p.startsWith(`${base}/`);
  if (p === '/' || under('/c')) return 'explore';
  if (under('/search')) return 'search';
  if (under('/appointments') || under('/booking') || under('/review')) return 'bookings';
  if (under('/account') || under('/saved') || under('/inbox') || under('/gift') || under('/help')) return 'account';
  return null;
}

/** Bottom tab bar for narrow screens (<760px). */
export default function TabBar() {
  const { user } = useAuth();
  const { openAuth } = useUi();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const active = activeTab(pathname);

  const tabs: { key: Exclude<TabKey, null>; label: string; go: () => void }[] = [
    { key: 'explore', label: 'Explore', go: () => navigate('/') },
    { key: 'search', label: 'Search', go: () => navigate('/search') },
    { key: 'bookings', label: 'Bookings', go: () => navigate('/appointments') },
    user
      ? { key: 'account', label: 'Account', go: () => navigate('/account') }
      : { key: 'account', label: 'Log in', go: () => openAuth() },
  ];

  return (
    <nav className="tabbar" aria-label="Main">
      {tabs.map((t) => {
        // Signed out, the last tab opens the login modal rather than a page — never "current".
        const on = t.key === active && !(t.key === 'account' && !user);
        return (
          <button key={t.key} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={t.go}>
            <i aria-hidden="true" />
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}
