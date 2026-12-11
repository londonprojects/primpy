import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { readLocal, writeLocal } from '../services/localStore';
import { clearInstallPrompt, getInstallPrompt, onInstallPromptChange } from './registerSW';
import { isIos, isNative, isStandalone } from './platform';

const STATE_KEY = 'installPrompt'; // 'dismissed' | 'installed' | 'ios-hint-shown'
const VIEWS_KEY = 'pageViews';
const MIN_VIEWS = 2; // never on the first page someone sees
const DELAY_MS = 2500;
/** Pages with their own bottom bar or a checkout in progress: never cover them. */
const QUIET = [/^\/venue\//, /^\/preview\//, /^\/business/, /^\/login/, /^\/register/, /^\/onboard/, /^\/verify/, /^\/reset/];

/**
 * Unobtrusive "Install Primpy" card (agent APP). Android/desktop Chromium: uses the captured beforeinstallprompt.
 * iOS Safari (no install API): a one-time "Share → Add to Home Screen" hint. Dismissal is remembered in localStorage.
 */
export default function InstallPrompt() {
  const { pathname } = useLocation();
  const [, force] = useState(0);
  const [show, setShow] = useState<'prompt' | 'ios' | null>(null);

  useEffect(() => onInstallPromptChange(() => force((n) => n + 1)), []);

  useEffect(() => {
    if (isNative() || isStandalone()) return;
    const views = readLocal<number>(VIEWS_KEY, 0) + 1;
    writeLocal(VIEWS_KEY, views);
    if (show || views < MIN_VIEWS || readLocal<string>(STATE_KEY, '') || QUIET.some((r) => r.test(pathname))) return;
    const t = window.setTimeout(() => {
      if (getInstallPrompt()) setShow('prompt');
      else if (isIos()) {
        setShow('ios');
        writeLocal(STATE_KEY, 'ios-hint-shown'); // one-time, even if they just ignore it
      }
    }, DELAY_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Leaving for a quiet page hides it again (it'd sit over the booking bar).
  const quiet = QUIET.some((r) => r.test(pathname));
  if (!show || quiet || (show === 'prompt' && !getInstallPrompt())) return null;

  const dismiss = () => {
    writeLocal(STATE_KEY, 'dismissed');
    setShow(null);
  };
  const install = async () => {
    const p = getInstallPrompt();
    if (!p) return dismiss();
    await p.prompt();
    const { outcome } = await p.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    writeLocal(STATE_KEY, outcome === 'accepted' ? 'installed' : 'dismissed');
    clearInstallPrompt();
    setShow(null);
  };

  return (
    <div className="install-card" role="dialog" aria-label="Install Primpy">
      <img src="/icons/icon-192.png" alt="" width={44} height={44} />
      <div className="install-text">
        <div className="install-title">Install Primpy</div>
        {show === 'prompt' ? (
          <div className="install-desc">Book faster from your home screen — works offline for your bookings.</div>
        ) : (
          <div className="install-desc">
            Tap <ShareIcon /> <b>Share</b>, then <b>Add to Home Screen</b>.
          </div>
        )}
      </div>
      {show === 'prompt' && (
        <button className="btn btn-teal btn-sm h40 btn-bold" onClick={install}>
          Install
        </button>
      )}
      <button className="install-x" aria-label="Dismiss" onClick={dismiss}>
        ×
      </button>
    </div>
  );
}

/** iOS Safari's share glyph (square with an up arrow). */
function ShareIcon() {
  return (
    <svg className="ios-share" width="14" height="16" viewBox="0 0 14 18" aria-hidden="true">
      <path d="M7 1v11M3 5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.5 8H2v9h10V8H9.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}
