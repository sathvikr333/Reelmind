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
