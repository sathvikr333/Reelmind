import { afterEach, describe, expect, it, vi } from 'vitest';
import middleware from '../../middleware';

const SECRET = 'a-secret-of-at-least-32-characters';

/** next() tells Vercel about changed request headers in the response's own headers. */
function forwarded(headers: Record<string, string>) {
  const answer = middleware(new Request('https://site.test/api/auth/login', { method: 'POST', headers }));
  const names = answer.headers.get('x-middleware-override-headers')?.split(',') ?? [];
  return Object.fromEntries(names.map((n) => [n.trim(), answer.headers.get(`x-middleware-request-${n.trim()}`)]));
}

describe('the /api middleware', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('passes on the visitor’s address with the secret, and keeps the rest', () => {
    vi.stubEnv('PROXY_SECRET', SECRET);
    expect(forwarded({ 'x-real-ip': '203.0.113.7', authorization: 'Bearer x' })).toMatchObject({
      'x-reelmind-proxy': SECRET,
      'x-reelmind-client-ip': '203.0.113.7',
      authorization: 'Bearer x',
    });
  });

  it('never lets a visitor’s own headers through', () => {
    vi.stubEnv('PROXY_SECRET', '');
    const sent = forwarded({ 'x-real-ip': '203.0.113.7', 'x-reelmind-proxy': 'guess', 'x-reelmind-client-ip': '1.1.1.1' });
    expect(sent).not.toHaveProperty('x-reelmind-proxy');
    expect(sent).not.toHaveProperty('x-reelmind-client-ip');
  });
});

const ask = (path: string, headers: Record<string, string> = {}) =>
  middleware(new Request(`https://site.example${path}`, { headers: { 'x-real-ip': '203.0.113.7', ...headers } }));
const target = (response: Response) => response.headers.get('x-middleware-rewrite');

describe('which API a deployment talks to', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('leaves production to vercel.json', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(target(ask('/api/movies'))).toBeNull();
    expect(ask('/api/movies').headers.get('x-middleware-next')).toBe('1');
  });

  it('gives a preview no API, rather than the real one', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    const response = ask('/api/movies');
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('no_api');
  });

  it('sends staging to its own API, and nowhere else', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('API_ORIGIN', 'https://staging.example/');
    expect(target(ask('/api/movies?sort=newest&limit=5'))).toBe('https://staging.example/movies?sort=newest&limit=5');
    for (const path of ['/api//evil.example/x', '/api/@evil.example', '/api/']) {
      expect(new URL(target(ask(path))!).host).toBe('staging.example');
    }
  });
});
