import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderApp } from '../test/render';
import { API, server } from '../test/server';
import { ResetPasswordPage } from './ResetPasswordPage';
import { VerifyEmailPage } from './VerifyEmailPage';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../context/AuthProvider';

const TOKEN = 'a'.repeat(40);
const visit = (path: string) => window.history.pushState(null, '', path);
afterEach(() => visit('/'));

const badLink = () =>
  HttpResponse.json({ detail: 'This link has expired or was already used.', code: 'bad_link' }, { status: 400 });

function record(path: string, reply: () => Response) {
  const sent: unknown[] = [];
  server.use(
    http.post(`${API}${path}`, async ({ request }) => {
      sent.push(await request.json());
      return reply();
    }),
  );
  return sent;
}
const noContent = () => new HttpResponse(null, { status: 204 });

const verifyPage = () =>
  render(
    <StrictMode>
      <AuthProvider>
        <MemoryRouter>
          <VerifyEmailPage />
        </MemoryRouter>
      </AuthProvider>
    </StrictMode>,
  );

describe('verify email', () => {
  it('uses the link once, even in StrictMode, and takes it out of the address bar', async () => {
    const sent = record('/auth/email/verify', noContent);
    visit(`/verify-email#token=${TOKEN}`);
    verifyPage();
    expect(window.location.hash).toBe('');
    expect(await screen.findByText(/email address is confirmed/i)).toBeInTheDocument();
    expect(sent).toEqual([{ token: TOKEN }]);
  });

  it('reads and removes a second link pasted into the same tab', async () => {
    const sent = record('/auth/email/verify', noContent);
    visit(`/verify-email#token=${TOKEN}`);
    verifyPage();
    await screen.findByText(/email address is confirmed/i);
    const second = 'b'.repeat(40);
    window.location.hash = `token=${second}`;
    await waitFor(() => expect(sent).toEqual([{ token: TOKEN }, { token: second }]));
    expect(window.location.hash).toBe('');
  });

  it('explains a used link', async () => {
    record('/auth/email/verify', badLink);
    visit(`/verify-email#token=${TOKEN}`);
    verifyPage();
    expect(await screen.findByText(/expired or was already used/i)).toHaveAttribute('role', 'status');
  });
});

const openReset = () => renderApp(<ResetPasswordPage />);
const choose = async (password: string) => {
  await userEvent.type(screen.getByLabelText('New password'), password);
  await userEvent.type(screen.getByLabelText('New password again'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Set new password' }));
};

describe('reset password', () => {
  it('with a link: sets the new password', async () => {
    const sent = record('/auth/password-reset/confirm', noContent);
    visit(`/reset-password#token=${TOKEN}`);
    openReset();
    expect(window.location.hash).toBe('');
    await choose('fresh-pass-1');
    expect(await screen.findByText(/password is changed/i)).toHaveFocus();
    expect(sent).toEqual([{ token: TOKEN, new_password: 'fresh-pass-1' }]);
  });

  it('a second link pasted into the same tab is the one used', async () => {
    const sent = record('/auth/password-reset/confirm', noContent);
    visit(`/reset-password#token=${TOKEN}`);
    openReset();
    const second = 'b'.repeat(40);
    window.location.hash = `token=${second}`;
    await waitFor(() => expect(window.location.hash).toBe(''));
    await choose('fresh-pass-1');
    await screen.findByText(/password is changed/i);
    expect(sent).toEqual([{ token: second, new_password: 'fresh-pass-1' }]);
  });

  it('a dead link leads to asking for a new one', async () => {
    record('/auth/password-reset/confirm', badLink);
    visit(`/reset-password#token=${TOKEN}`);
    openReset();
    await choose('fresh-pass-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Ask for a new link' }));
    expect(await screen.findByLabelText(/email address/i)).toBeInTheDocument();
  });

  it('without a link: asks for the email and gives a neutral answer', async () => {
    const sent = record('/auth/password-reset/request', () => HttpResponse.json({ status: 'ok' }, { status: 202 }));
    openReset();
    await userEvent.type(await screen.findByLabelText(/email address/i), 'ada@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(/if that address has an account/i)).toHaveFocus();
    expect(sent).toEqual([{ email: 'ada@example.com' }]);
  });

  it('says so when email is off', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ email: false, avatars: false })));
    openReset();
    expect(await screen.findByText(/isn’t available on this server/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send reset link' })).not.toBeInTheDocument());
  });
});
