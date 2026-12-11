import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUi } from '../context/UiContext';
import { useInbox } from '../hooks/useInbox';
import { useNarrow, useOnline } from '../hooks/useMedia';
import { firstName } from '../utils/format';
import Logo from './Logo';

/** Pages that already have their own search box, so the header one would duplicate it. */
function hasOwnSearch(pathname: string): boolean {
  return pathname === '/' || pathname === '/search';
}

export default function Header() {
  const { user } = useAuth();
  const { openAuth } = useUi();
  const narrow = useNarrow();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isBusiness = !!user && (user.role === 'barber' || user.role === 'admin');

  return (
    <>
      <header className="header">
        <div className="wrap header-inner">
          <Logo onClick={() => navigate('/')} />
          {!narrow && (
            <>
              {!hasOwnSearch(pathname) && (
                <button className="search-pill" onClick={() => navigate('/search')}>
                  <i aria-hidden="true" />
                  Search treatments or venues
                </button>
              )}
              <nav className="nav" aria-label="Main">
                <button className="nav-link" onClick={() => navigate('/search')}>
                  Explore
                </button>
                {isBusiness ? (
                  <button className="nav-link" onClick={() => navigate('/business')}>
                    Dashboard
                  </button>
                ) : (
                  <button className="nav-link" onClick={() => navigate('/business/signup')}>
                    For business
                  </button>
                )}
                {user ? (
                  <AccountMenu />
                ) : (
                  <button className="btn btn-teal btn-sm h44 header-login" onClick={() => openAuth()}>
                    Log in
                  </button>
                )}
              </nav>
            </>
          )}
        </div>
      </header>
      {!online && (
        <div className="offline">You're offline — showing your saved bookings. We'll sync when you're back.</div>
      )}
    </>
  );
}

/** Avatar button + dropdown with the signed-in user's pages. */
function AccountMenu() {
  const { user, signOut } = useAuth();
  const { unreadCount } = useInbox();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // Close on route change.
  useEffect(() => setOpen(false), [pathname]);

  // Click/tap outside closes; focus the first item when opening.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  if (!user) return null;

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  const onMenuKey = (e: ReactKeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(i + 1) % list.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(i - 1 + list.length) % list.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      list[list.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const onButtonKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setOpen(true);
    } else if (e.key === 'Escape' && open) {
      setOpen(false);
    }
  };

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  const logOut = async () => {
    setOpen(false);
    await signOut();
    navigate('/');
  };

  return (
    <div className="acct" ref={rootRef}>
      <button
        ref={buttonRef}
        className="avatar-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Account menu for ${user.displayName}${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
      >
        <span className="acct-av">
          {user.avatar ? <img src={user.avatar} alt="" /> : user.displayName[0]?.toUpperCase()}
          {unreadCount > 0 && <b className="acct-dot" aria-hidden="true" />}
        </span>
        {firstName(user.displayName)}
        <svg className="acct-chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="acct-menu" id={menuId} role="menu" aria-label="Account" ref={menuRef} onKeyDown={onMenuKey}>
          <button role="menuitem" onClick={() => go('/appointments')}>My bookings</button>
          <button role="menuitem" onClick={() => go('/saved')}>Saved</button>
          <button role="menuitem" onClick={() => go('/inbox')}>
            Inbox
            {unreadCount > 0 && <span className="unread" aria-label={`${unreadCount} unread`}>{unreadCount}</span>}
          </button>
          <button role="menuitem" onClick={() => go('/account')}>Account</button>
          <div className="acct-sep" role="separator" />
          <button role="menuitem" onClick={logOut}>Log out</button>
        </div>
      )}
    </div>
  );
}
