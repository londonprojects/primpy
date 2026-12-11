import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { UserDataProvider } from './context/UserDataContext';
import { UiProvider } from './context/UiContext';
import { AnalyticsPreference, startAnalytics } from './analytics';
// PWA + store apps (agent APP): service worker, install prompt, push
import { startPwa } from './pwa/registerSW';
import PwaRoot from './pwa/PwaRoot';

startAnalytics();
startPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <UserDataProvider>
          <AnalyticsPreference />
          <UiProvider>
            <App />
            <PwaRoot />
          </UiProvider>
        </UserDataProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
