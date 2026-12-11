/**
 * Service worker registration + install-prompt capture (agent APP). See public/sw.js for the caching rules.
 * Production web only: no SW in `vite dev` (it would cache dev modules) or inside the Capacitor store apps
 * (they ship the bundle on-device already).
 */
import { isNative } from './platform';

/** Chrome/Edge/Android's deferred install prompt. */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

export const getInstallPrompt = (): BeforeInstallPromptEvent | null => deferredPrompt;
export const clearInstallPrompt = (): void => {
  deferredPrompt = null;
  promptListeners.forEach((f) => f());
};
export function onInstallPromptChange(f: () => void): () => void {
  promptListeners.add(f);
  return () => promptListeners.delete(f);
}

let registration: Promise<ServiceWorkerRegistration | null> = Promise.resolve(null);

/** The site's single service worker (also used by Firebase Cloud Messaging), or null where there is none. */
export const swRegistration = (): Promise<ServiceWorkerRegistration | null> => registration;

export function startPwa(): void {
  if (typeof window === 'undefined' || isNative()) return;

  // The browser fires this early (often before React mounts), so capture it at startup.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own, quieter prompt (src/pwa/InstallPrompt.tsx)
    deferredPrompt = e as BeforeInstallPromptEvent;
    promptListeners.forEach((f) => f());
  });
  window.addEventListener('appinstalled', () => {
    try {
      localStorage.setItem('primpy:installPrompt', '"installed"');
    } catch {
      /* ignore */
    }
    clearInstallPrompt();
  });

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  registration = new Promise((resolve) => {
    const go = () =>
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then(resolve)
        .catch((err) => {
          console.warn('[pwa] service worker registration failed', err);
          resolve(null);
        });
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go, { once: true });
  });
}
