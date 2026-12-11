import { Capacitor } from '@capacitor/core';

/** True inside the Capacitor iOS/Android wrapper (the store apps); false in any browser, installed PWA included. */
export const isNative = (): boolean => Capacitor.isNativePlatform();

export type PushPlatform = 'web' | 'android' | 'ios';
export const pushPlatform = (): PushPlatform => {
  const p = Capacitor.getPlatform();
  return p === 'android' || p === 'ios' ? p : 'web';
};

/** Running as an installed app (home-screen PWA or store wrapper), not a browser tab. */
export function isStandalone(): boolean {
  if (isNative()) return true;
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone/iPad (iPadOS reports itself as a Mac with touch). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}
