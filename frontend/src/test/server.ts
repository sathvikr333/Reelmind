/* A fake API for tests (MSW): each test adds the answers it needs with server.use(). */
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { settingsDto } from './fixtures';

export const API = 'http://api.test';
export const server = setupServer(
  // Asked for by the frame around every page, so every test gets an answer.
  http.get(`${API}/me/settings`, () => HttpResponse.json(settingsDto())),
  http.get(`${API}/me/notifications`, () => HttpResponse.json({ items: [], next_cursor: null, unread: 0 })),
  http.get(`${API}/me/two-factor`, () =>
    HttpResponse.json({ available: true, enabled: false, recovery_codes_left: 0 }),
  ),
  http.get(`${API}/features`, () => HttpResponse.json({ email: true, avatars: true })),
);
