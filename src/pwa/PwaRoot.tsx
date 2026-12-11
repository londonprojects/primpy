import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import InstallPrompt from './InstallPrompt';
import { refreshPushToken, startNativePushHandlers } from './push';

/** App-wide PWA / store-app bits (agent APP): install prompt, push token refresh, native notification taps. */
export default function PwaRoot() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const uid = user?.id;

  useEffect(() => {
    startNativePushHandlers(navigate).catch(() => undefined);
    // navigate is stable for the router's lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (uid) refreshPushToken(uid);
  }, [uid]);

  return <InstallPrompt />;
}
