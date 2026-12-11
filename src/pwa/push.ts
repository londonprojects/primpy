/**
 * Booking reminders & last-minute deals by push (agent APP).
 *
 * Web: Firebase Cloud Messaging with the site's own service worker (public/sw.js) — needs VITE_FIREBASE_VAPID_KEY
 *      and VITE_FIREBASE_APP_ID; without them (or without SW/Push support) the push UI is hidden.
 * Store apps (Capacitor): @capacitor/push-notifications gives the FCM registration token on Android; on iOS the
 *      AppDelegate hands over the FCM token too (see docs/MOBILE_APPS.md), so the backend treats them the same.
 *
 * Tokens live in a private, owner-only doc (users/{uid} itself is readable by any signed-in user):
 *   users/{uid}/private/push = { pushTokens: { [tokenId]: { token, platform, updatedAt } }, marketingPush?: bool }
 * functions/push.js reads it, sends reminders and prunes tokens FCM reports as dead.
 * `marketingPush: true` opts in to last-minute slot offers.
 */
import { deleteDoc, deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { app, db } from '../firebase';
import { readLocal, removeLocal, writeLocal } from '../services/localStore';
import { isNative, pushPlatform } from './platform';
import { swRegistration } from './registerSW';

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY || '';
const localKey = (uid: string) => `pushTokenId:${uid}`;
/** users/{uid}/private/push — see firestore.rules (APP block). */
export const pushDoc = (uid: string) => doc(db, 'users', uid, 'private', 'push');

/** Short stable id for a token (map key). Not security-relevant; avoids crypto.subtle, which some WebViews lack. */
export function tokenId(token: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `t${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

let supportCache: Promise<boolean> | null = null;
/** Whether this device/browser can get booking reminders at all (hides the push UI when not). */
export function pushAvailable(): Promise<boolean> {
  if (supportCache) return supportCache;
  supportCache = (async () => {
    if (isNative()) return true;
    if (!VAPID_KEY || !import.meta.env.VITE_FIREBASE_APP_ID) return false;
    if (typeof window === 'undefined' || !('Notification' in window) || !('PushManager' in window)) return false;
    if (!(await swRegistration())) return false;
    const { isSupported } = await import('firebase/messaging');
    return isSupported().catch(() => false);
  })();
  return supportCache;
}

/** Push is switched on for this user on this device. */
export function pushEnabledHere(uid: string): boolean {
  if (!readLocal<string>(localKey(uid), '')) return false;
  if (!isNative() && typeof Notification !== 'undefined' && Notification.permission !== 'granted') return false;
  return true;
}

export function pushPermissionDenied(): boolean {
  return !isNative() && typeof Notification !== 'undefined' && Notification.permission === 'denied';
}

async function saveToken(uid: string, token: string): Promise<void> {
  const id = tokenId(token);
  await setDoc(
    pushDoc(uid),
    { pushTokens: { [id]: { token, platform: pushPlatform(), updatedAt: serverTimestamp() } } },
    { merge: true },
  );
  writeLocal(localKey(uid), id);
}

async function nativeToken(): Promise<string> {
  const { PushNotifications } = await import('@capacitor/push-notifications');
  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await PushNotifications.requestPermissions();
  if (perm.receive !== 'granted') throw new Error('Notifications are turned off for Primpy in your phone’s settings.');
  return new Promise<string>((resolve, reject) => {
    const subs: Promise<{ remove: () => Promise<void> }>[] = [];
    const done = () => subs.forEach((s) => s.then((h) => h.remove()).catch(() => undefined));
    subs.push(PushNotifications.addListener('registration', (t) => { done(); resolve(t.value); }));
    subs.push(PushNotifications.addListener('registrationError', (e) => { done(); reject(new Error(e.error || 'Could not register for notifications.')); }));
    PushNotifications.register().catch((e) => { done(); reject(e); });
  });
}

async function webToken(): Promise<string> {
  const reg = await swRegistration();
  if (!reg) throw new Error('Notifications aren’t available in this browser.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'Notifications are blocked for this site — allow them in your browser settings.' : 'Notifications weren’t allowed.');
  }
  const { getMessaging, getToken } = await import('firebase/messaging');
  return getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
}

/** Ask permission, get this device's FCM token and store it on users/{uid}. Throws a user-facing message. */
export async function enablePush(uid: string): Promise<void> {
  const token = isNative() ? await nativeToken() : await webToken();
  if (!token) throw new Error('Could not turn on notifications. Please try again.');
  await saveToken(uid, token);
}

/** Stop pushes to this device: forget the token here and remove it from the user's doc. */
export async function disablePush(uid: string): Promise<void> {
  const id = readLocal<string>(localKey(uid), '');
  if (isNative()) {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    await PushNotifications.unregister().catch(() => undefined);
  } else {
    try {
      const { getMessaging, deleteToken } = await import('firebase/messaging');
      await deleteToken(getMessaging(app));
    } catch {
      /* token already gone */
    }
  }
  if (id) await updateDoc(pushDoc(uid), { [`pushTokens.${id}`]: deleteField() }).catch(() => undefined);
  removeLocal(localKey(uid));
}

/** Opt in/out of last-minute slot offers by push (sent by functions/push.js primpy_sendLastMinuteSlot). */
export async function setMarketingPush(uid: string, on: boolean): Promise<void> {
  await setDoc(pushDoc(uid), { marketingPush: on }, { merge: true });
}

/** Store apps: open the booking a tapped notification points at. Call once at startup. */
export async function startNativePushHandlers(navigate: (path: string) => void): Promise<void> {
  if (!isNative()) return;
  const { PushNotifications } = await import('@capacitor/push-notifications');
  await PushNotifications.addListener('pushNotificationActionPerformed', (a) => {
    const link = (a.notification.data as { link?: string } | undefined)?.link;
    if (link && link.startsWith('/')) navigate(link);
  });
}

/** Tokens rotate: on each start, if push is on here, re-read the token (no prompt) and store it if it changed. */
export async function refreshPushToken(uid: string): Promise<void> {
  if (!pushEnabledHere(uid) || !(await pushAvailable())) return;
  try {
    const old = readLocal<string>(localKey(uid), '');
    const token = isNative() ? await nativeToken() : await webToken();
    if (token && tokenId(token) !== old) {
      await saveToken(uid, token);
      if (old) await updateDoc(pushDoc(uid), { [`pushTokens.${old}`]: deleteField() }).catch(() => undefined);
    }
  } catch {
    /* offline or permission revoked: the reminder job prunes dead tokens */
  }
}

/** Account deletion: stop pushes here and delete users/{uid}/private/push. Never throws. */
export async function deletePushData(uid: string): Promise<void> {
  await disablePush(uid).catch(() => undefined);
  await deleteDoc(pushDoc(uid)).catch(() => undefined);
}
