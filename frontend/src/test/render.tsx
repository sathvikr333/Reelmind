import { render } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../components/Toast/ToastProvider';
import { AuthProvider } from '../context/AuthProvider';
import { PreferencesProvider } from '../context/PreferencesProvider';
import { WatchlistProvider } from '../context/WatchlistProvider';
import { authBody } from './fixtures';
import { API, server } from './server';

/** The page inside the same providers the app uses, at the URL `at`.
    `toasts` shows messages too; without it only the page's own alerts exist. */
export function renderApp(ui: ReactNode, { at = '/', path = '*', toasts = false } = {}) {
  const app = (
    <AuthProvider>
      <PreferencesProvider>
      <WatchlistProvider>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route path={path} element={ui} />
          </Routes>
        </MemoryRouter>
      </WatchlistProvider>
      </PreferencesProvider>
    </AuthProvider>
  );
  return render(toasts ? <ToastProvider>{app}</ToastProvider> : app);
}

/** Start the test as someone who already has a session cookie. */
export function signedIn(id = 1, username = 'ada') {
  localStorage.setItem('reelmind.hasSession', '1');
  server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody(id, username))));
}
