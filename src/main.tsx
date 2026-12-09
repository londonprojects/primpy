import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { UserDataProvider } from './context/UserDataContext';
import { UiProvider } from './context/UiContext';
import { AnalyticsPreference, startAnalytics } from './analytics';

startAnalytics();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <UserDataProvider>
          <AnalyticsPreference />
          <UiProvider>
            <App />
          </UiProvider>
        </UserDataProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
