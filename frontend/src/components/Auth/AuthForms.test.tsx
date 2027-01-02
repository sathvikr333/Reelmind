import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { endSession } from '../../api/client';
import { useAuth } from '../../context/authContext';
import { authBody } from '../../test/fixtures';
import { renderApp } from '../../test/render';
import { API, server } from '../../test/server';
import { AuthDialog } from './AuthDialog';

beforeAll(() => AuthDialog.preload()); // downloaded when needed; a busy computer takes a while

function Start() {
  const { user, openAuth } = useAuth();
  return (
    <>
      <p>{user ? `hello ${user.name}` : 'guest'}</p>
      <button type="button" onClick={() => openAuth('login')}>
        open login
      </button>
      <button type="button" onClick={() => openAuth('signup')}>
        open signup
      </button>
    </>
  );
}

/** Answers POST requests to `path` one after the other; the last one stays. */
function answers(path: string, ...replies: (() => Response)[]) {
  const sent: unknown[] = [];
  server.use(
    http.post(`${API}${path}`, async ({ request }) => {
      sent.push(await request.json());
      return replies[Math.min(sent.length, replies.length) - 1]();
    }),
  );
  return sent;
}
const refuse = (status: number, body: object, headers?: Record<string, string>) => () =>
  HttpResponse.json(body, { status, headers });
const welcome = () => HttpResponse.json(authBody());

async function open(which: 'login' | 'signup') {
  server.use(http.get(`${API}/me/watchlist`, () => HttpResponse.json([])));
  renderApp(<Start />);
  await userEvent.click(screen.getByRole('button', { name: `open ${which}` }));
  await screen.findByRole('tablist'); // the forms are downloaded when first opened
}
const email = () => screen.getByLabelText('Email');
const password = () => screen.getByLabelText('Password');
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

afterEach(() => endSession());

describe('sign up', () => {
  async function fill() {
    await open('signup');
    await userEvent.type(screen.getByLabelText('Username'), 'ada');
    await userEvent.type(email(), 'ada@example.com');
    await userEvent.type(password(), 'onlyletters'); // the server asks for length, nothing else
    await userEvent.click(screen.getByRole('checkbox'));
  }

  it('says what is wrong when you leave a field, not while typing or passing through', async () => {
    await open('signup');
    await userEvent.tab(); // username -> email, nothing typed
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.type(email(), 'ada@');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.tab();
    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/);
    expect(email()).toHaveAttribute('aria-invalid', 'true');
    expect(email()).toHaveAccessibleDescription(/valid email/);
    await userEvent.type(email(), 'example.com');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // fixed: gone at once
  });

  it('submitting too early shows every mistake and focuses the first', async () => {
    const sent = answers('/auth/register', welcome);
    await open('signup');
    await userEvent.type(email(), 'ada@example.com');
    await press('Create account');
    expect(screen.getByLabelText('Username')).toHaveFocus();
    expect(screen.getAllByRole('alert')).toHaveLength(3); // username, password, privacy policy
    expect(sent).toEqual([]);
  });

  it.each([
    ['That username is taken.', 'Username'],
    ['That email is already registered. Try logging in.', 'Email'],
  ])('"%s" is shown at its field, and what was typed stays', async (detail, label) => {
    answers('/auth/register', refuse(409, { detail }));
    await fill();
    await press('Create account');
    const field = await screen.findByLabelText(label);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveFocus();
    expect(password()).toHaveValue('onlyletters');
    await userEvent.type(field, 'x');
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('a 422 is put at its field in plain words', async () => {
    answers(
      '/auth/register',
      refuse(422, {
        detail: 'email: value is not a valid email address',
        errors: [{ field: 'email', message: 'value is not a valid email address: The part after…' }],
      }),
    );
    await fill();
    await press('Create account');
    await waitFor(() => expect(email()).toHaveFocus());
    expect(email()).toHaveAccessibleDescription(/^Enter a valid email address/);
    expect(screen.queryByText(/value is not/)).not.toBeInTheDocument();
  });

  it('says so when new accounts are switched off', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ sign_up: false })));
    await open('signup');
    expect(await screen.findByText(/new accounts are switched off/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
  });
});

describe('sign in', () => {
  async function submit() {
    await open('login');
    await userEvent.type(email(), 'ada@example.com');
    await userEvent.type(password(), 'a password');
    await press('Log in');
  }

  it.each([
    ['a wrong password', refuse(401, { detail: 'Incorrect email or password.' }), /^Incorrect email or password\.$/],
    ['too many tries', refuse(429, { detail: 'x' }, { 'Retry-After': '290' }), /too many tries.*in 5 minutes/i],
    ['a crash', refuse(500, { detail: 'x', request_id: 'req-9' }), /on our side, not with what you typed.*req-9/i],
    ['no connection', () => HttpResponse.error(), /can’t reach ReelMind/i],
    ['a feature that is off', refuse(503, { detail: 'x', code: 'feature_off' }), /switched off at the moment/i],
  ])('%s is a message for the form, and nothing typed is lost', async (_, reply, message) => {
    answers('/auth/login', reply);
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(email()).toHaveValue('ada@example.com');
    expect(email()).not.toHaveAttribute('aria-invalid');
    expect(password()).toHaveValue('a password');
  });
});

describe('two-factor sign-in', () => {
  const step = () => HttpResponse.json({ two_factor_required: true, ticket: 'the-ticket' });
  const codeField = () => screen.findByLabelText('Code from your authenticator app');

  async function reachStep(...replies: (() => Response)[]) {
    answers('/auth/login', step);
    const sent = answers('/auth/login/two-factor', ...replies);
    await open('login');
    await userEvent.type(email(), 'ada@example.com');
    await userEvent.type(password(), 'a password');
    await press('Log in');
    return { sent, field: await codeField() };
  }

  it('a pasted code with a space sends itself, once', async () => {
    const { sent, field } = await reachStep(welcome);
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('inputmode', 'numeric');
    expect(field).toHaveAttribute('autocomplete', 'one-time-code');
    // Not signed in yet, and the ticket is nowhere it could be read later.
    expect(screen.getByText('guest')).toBeInTheDocument();
    expect(localStorage.getItem('reelmind.hasSession')).toBeNull();
    expect(JSON.stringify({ ...localStorage, ...sessionStorage }) + window.location.href).not.toContain('the-ticket');
    await userEvent.paste('123 456');
    expect(await screen.findByText('hello ada')).toBeInTheDocument();
    expect(sent).toEqual([{ ticket: 'the-ticket', code: '123456' }]);
  });

  it('a wrong code can be replaced by the next one', async () => {
    const { sent, field } = await reachStep(refuse(401, { detail: 'x', code: 'wrong_code' }), welcome);
    await userEvent.type(field, '111111');
    expect(await screen.findByRole('alert')).toHaveTextContent(/that code isn’t right/i);
    expect(field).toHaveFocus();
    await userEvent.clear(field);
    await userEvent.type(field, '222222');
    expect(await screen.findByText('hello ada')).toBeInTheDocument();
    expect(sent).toHaveLength(2);
  });

  it('takes a recovery code instead', async () => {
    const { sent } = await reachStep(welcome);
    await press('Use a recovery code instead');
    const field = screen.getByLabelText('Recovery code');
    expect(field).toHaveFocus();
    await userEvent.type(field, 'abcd-efgh');
    await press('Continue');
    expect(screen.getByRole('alert')).toHaveTextContent('16 letters and digits');
    expect(sent).toEqual([]);
    await userEvent.type(field, '-2345-mnop');
    await press('Continue');
    expect(await screen.findByText('hello ada')).toBeInTheDocument();
    expect(sent).toEqual([{ ticket: 'the-ticket', code: 'ABCDEFGH2345MNOP' }]);
  });

  it('an expired ticket leads back to the password, with the reason', async () => {
    const { field } = await reachStep(refuse(401, { detail: 'x', code: 'sign_in_again' }));
    await userEvent.type(field, '123456');
    expect(await screen.findByRole('alert')).toHaveTextContent('That took too long. Please log in again.');
    expect(email()).toHaveValue('ada@example.com');
    expect(password()).toHaveValue('');
    expect(password()).toHaveFocus();
  });

  it('says that a recovery code still works when app codes can’t be checked', async () => {
    const { field } = await reachStep(
      refuse(503, { detail: 'Codes can’t be checked right now. A recovery code still works.', code: 'two_factor_unavailable' }),
    );
    await userEvent.type(field, '123456');
    expect(await screen.findByRole('alert')).toHaveTextContent(/a recovery code still works/i);
  });

  it('the way back to the start', async () => {
    await reachStep(welcome);
    await press('Back to the start');
    expect(password()).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
