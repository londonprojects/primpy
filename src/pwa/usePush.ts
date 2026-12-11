import { useCallback, useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { disablePush, enablePush, pushAvailable, pushEnabledHere, pushPermissionDenied, setMarketingPush } from './push';

/** Push state for the signed-in user on this device (agent APP). `available: false` means: hide all push UI. */
export function usePush(uid: string | undefined) {
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    pushAvailable().then((ok) => live && setAvailable(ok));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!uid || !available) return;
    let live = true;
    setEnabled(pushEnabledHere(uid));
    getDoc(doc(db, 'users', uid))
      .then((s) => live && setMarketing(s.get('marketingPush') === true))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [uid, available]);

  const run = useCallback(async (f: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }, []);

  const toggleReminders = useCallback(
    () =>
      uid &&
      run(async () => {
        if (enabled) {
          await disablePush(uid);
          setEnabled(false);
        } else {
          await enablePush(uid);
          setEnabled(true);
        }
      }),
    [uid, enabled, run],
  );

  const toggleMarketing = useCallback(
    () =>
      uid &&
      run(async () => {
        const next = !marketing;
        // Deals arrive on the same devices as reminders, so switching deals on also turns push on here.
        if (next && !enabled) {
          await enablePush(uid);
          setEnabled(true);
        }
        await setMarketingPush(uid, next);
        setMarketing(next);
      }),
    [uid, marketing, enabled, run],
  );

  return { available, enabled, marketing, busy, error, denied: pushPermissionDenied(), toggleReminders, toggleMarketing };
}
