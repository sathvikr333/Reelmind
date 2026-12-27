import { render } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../context/AuthProvider';
import { PreferencesProvider } from '../context/PreferencesProvider';
import { WatchlistProvider } from '../context/WatchlistProvider';
import { authBody } from './fixtures';
import { API, server } from './server';

/** The page inside the same providers the app uses, at the URL `at`. */
export function renderApp(ui: ReactNode, { at = '/', path = '*' } = {}) {
  return render(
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
    </AuthProvider>,
  );
}

/** Start the test as someone who already has a session cookie. */
export function signedIn(id = 1, username = 'ada') {
  localStorage.setItem('reelmind.hasSession', '1');
  server.use(http.post(`${API}/auth/refresh`, () => HttpResponse.json(authBody(id, username))));
}
