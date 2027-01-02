import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGroup, type GroupFields } from '../api/groups';
import { endSession, startSession } from '../api/client';
import { logWatch } from '../api/users';
import { groupDto } from '../test/groupFixtures';
import { API, server } from '../test/server';
import { randomId } from './idempotency';

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

afterEach(() => endSession());

describe('randomId', () => {
  it('is a UUID, also where crypto.randomUUID is missing', () => {
    expect(randomId()).toMatch(UUID);
    const { getRandomValues } = crypto;
    vi.stubGlobal('crypto', { getRandomValues: getRandomValues.bind(crypto) });
    const [a, b] = [randomId(), randomId()];
    expect(a).toMatch(UUID);
    expect(a).not.toBe(b);
  });
});

describe('Idempotency-Key', () => {
  /** Answers 500 until `ok` is set, and remembers the keys it was sent. */
  function endpoint(path: string, body: object) {
    const seen = { ok: false, keys: [] as (string | null)[] };
    server.use(
      http.post(API + path, ({ request }) => {
        seen.keys.push(request.headers.get('idempotency-key'));
        return seen.ok ? HttpResponse.json(body) : new HttpResponse(null, { status: 500 });
      }),
    );
    return seen;
  }
  const fields: GroupFields = { name: 'Owls', description: '', visibility: 'private', coverMovieId: null };
  const entry = {
    id: 1,
    watched_on: '2026-01-02',
    rewatch: false,
    rating: null,
    movie: { id: 1, title: 'Film 1', release_year: 2010, poster_path: null, runtime_minutes: 100 },
  };

  it('stays the same for the same group until it is created', async () => {
    const seen = endpoint('/groups', groupDto(1));
    await expect(createGroup(fields)).rejects.toThrow();
    await expect(createGroup({ ...fields, name: 'Bats' })).rejects.toThrow();
    seen.ok = true;
    await createGroup({ ...fields });
    await createGroup(fields); // on purpose: a second group with the same name
    const [first, changed, retried, again] = seen.keys;
    expect(first).toMatch(UUID);
    expect(retried).toBe(first);
    expect(new Set([first, changed, again]).size).toBe(3);
  });

  it('stays the same for the same watch, and a rewatch gets its own', async () => {
    const seen = endpoint('/me/diary', entry);
    await expect(logWatch(1, '2026-01-02')).rejects.toThrow();
    await expect(logWatch(2, '2026-01-02')).rejects.toThrow(); // another film in between
    seen.ok = true;
    await logWatch(1, '2026-01-02');
    await logWatch(1, '2026-01-02');
    const [first, other, retried, rewatch] = seen.keys;
    expect(first).toMatch(UUID);
    expect(retried).toBe(first);
    expect(new Set([first, other, rewatch]).size).toBe(3);
  });

  it('is never shared between accounts', async () => {
    const seen = endpoint('/groups', groupDto(1));
    startSession('a', 1);
    await expect(createGroup(fields)).rejects.toThrow();
    startSession('b', 2);
    await expect(createGroup(fields)).rejects.toThrow();
    expect(seen.keys[0]).not.toBe(seen.keys[1]);
  });
});
