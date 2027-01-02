import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '../api/client';
import { toMovie } from '../api/movies';
import { ToastProvider } from '../components/Toast/ToastProvider';
import { AuthProvider } from '../context/AuthProvider';
import { deferred, movieDto, statsDto } from '../test/fixtures';
import { signedIn } from '../test/render';
import { API, server } from '../test/server';
import { useFilmActivity } from './useFilmActivity';

const wrapper = ({ children }: { children: ReactNode }) => (
  <ToastProvider>
    <AuthProvider>{children}</AuthProvider>
  </ToastProvider>
);
const film = (id: number) => toMovie(movieDto(id));
const NOTHING = { rating: null, reaction: null, review: null, times_watched: 0, last_watched_on: null };
const me = http.get(`${API}/movies/:id/me`, () => HttpResponse.json(NOTHING));
const fail = () => new HttpResponse(null, { status: 500 });

afterEach(() => endSession());

async function open(id = 1) {
  const hook = renderHook(({ movie }) => useFilmActivity(movie), { wrapper, initialProps: { movie: film(id) } });
  await waitFor(() => expect(hook.result.current.signedIn && hook.result.current.mine).toBeTruthy());
  return hook;
}

/** A rating endpoint whose answers are released one by one. */
function ratingServer() {
  const calls: { rating: number; answer: (ok?: boolean) => void }[] = [];
  server.use(
    http.put(`${API}/movies/:id/rating`, async ({ request }) => {
      const { rating } = (await request.json()) as { rating: number };
      const gate = deferred<boolean>();
      calls.push({ rating, answer: (ok = true) => gate.resolve(ok) });
      return (await gate.promise) ? HttpResponse.json(statsDto({ rating_avg: rating, rating_count: 1 })) : fail();
    }),
  );
  return calls;
}

describe('useFilmActivity', () => {
  it('sends one request at a time and ends on the last chosen rating', async () => {
    signedIn();
    server.use(me);
    const calls = ratingServer();
    const { result } = await open();
    act(() => result.current.rate(3));
    act(() => result.current.rate(5));
    act(() => result.current.rate(8));
    expect(result.current.mine?.rating).toBe(8);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].rating).toBe(8); // 5 was never worth sending
    act(() => calls[1].answer());
    await waitFor(() => expect(result.current.stats.ratingAvg).toBe(8));
    expect(result.current.mine?.rating).toBe(8);
  });

  it('a failure superseded by a newer choice rolls nothing back', async () => {
    signedIn();
    server.use(me);
    const calls = ratingServer();
    const { result } = await open();
    act(() => result.current.rate(3));
    act(() => result.current.rate(6));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer(false));
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer());
    await waitFor(() => expect(result.current.stats.ratingAvg).toBe(6));
    expect(result.current.mine?.rating).toBe(6);
    expect(screen.queryByText(/didn’t save/)).not.toBeInTheDocument();
  });

  it('rolls back only the failed field, to the last confirmed value', async () => {
    signedIn();
    server.use(
      me,
      http.put(`${API}/movies/:id/reaction`, () => HttpResponse.json(statsDto({ like_count: 1 }))),
    );
    const calls = ratingServer();
    const { result } = await open();
    act(() => result.current.rate(4));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer());
    await waitFor(() => expect(result.current.stats.ratingAvg).toBe(4));
    act(() => result.current.rate(9));
    act(() => result.current.react('like'));
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer(false));
    await waitFor(() => expect(result.current.mine?.rating).toBe(4));
    await waitFor(() => expect(result.current.stats.ratingAvg).toBeNull()); // the like's answer arrived
    expect(result.current.stats.likeCount).toBe(1);
    expect(result.current.mine).toMatchObject({ rating: 4, reaction: 'like' });
    expect(screen.getByText(/^Your rating of Film 1 didn’t save/)).toBeInTheDocument();
    act(() => result.current.rate(5)); // trying again closes the message
    expect(screen.queryByText(/didn’t save/)).not.toBeInTheDocument();
  });

  it('logging a watch and posting a review keep a pending rating', async () => {
    signedIn();
    server.use(
      me,
      http.post(`${API}/me/diary`, () =>
        HttpResponse.json({
          id: 1,
          watched_on: '2026-01-02',
          rewatch: false,
          rating: null,
          movie: { id: 1, title: 'Film 1', release_year: 2010, poster_path: null, runtime_minutes: 100 },
        }),
      ),
      http.post(`${API}/movies/1/reviews`, () =>
        HttpResponse.json({
          id: 7,
          movie_id: 1,
          body: 'Good',
          created_at: 'a',
          updated_at: 'a',
          username: 'ada',
          author_rating: null,
        }),
      ),
    );
    const calls = ratingServer();
    const { result } = await open();
    act(() => result.current.rate(7));
    await act(() => result.current.logWatch('2026-01-02'));
    await act(() => result.current.saveReview('Good'));
    expect(result.current.mine).toMatchObject({ rating: 7, timesWatched: 1 });
    expect(result.current.stats.reviewCount).toBe(1);
    // The rating was sent before the review existed: its count must not undo ours.
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer());
    await waitFor(() => expect(result.current.stats.ratingAvg).toBe(7));
    expect(result.current.stats.reviewCount).toBe(1);
    expect(result.current.mine?.review?.id).toBe(7);
  });

  it('a late answer for the previous film does not touch the current one', async () => {
    signedIn();
    server.use(me);
    const calls = ratingServer();
    const hook = await open(1);
    act(() => hook.result.current.rate(2));
    await waitFor(() => expect(calls).toHaveLength(1));
    hook.rerender({ movie: film(2) });
    await waitFor(() => expect(hook.result.current.mine).toBeTruthy());
    act(() => calls[0].answer());
    await new Promise((r) => setTimeout(r, 50));
    expect(hook.result.current.mine?.rating).toBeNull();
    expect(hook.result.current.stats.ratingAvg).toBeNull();
  });

  describe('like and dislike counts', () => {
    /** 5 likes and 2 dislikes, and you already like it. */
    async function liked() {
      signedIn();
      server.use(http.get(`${API}/movies/:id/me`, () => HttpResponse.json({ ...NOTHING, reaction: 'like' })));
      const movie = toMovie(movieDto(1, { like_count: 5, dislike_count: 2 }));
      const hook = renderHook(() => useFilmActivity(movie), { wrapper });
      await waitFor(() => expect(hook.result.current.mine?.reaction).toBe('like'));
      return hook.result;
    }
    const counts = (result: Awaited<ReturnType<typeof liked>>) => [
      result.current.stats.likeCount,
      result.current.stats.dislikeCount,
    ];

    it('move with the click, before the server answers, and then follow the server', async () => {
      const result = await liked();
      const gate = deferred();
      server.use(
        http.put(`${API}/movies/1/reaction`, async () => {
          await gate.promise;
          return HttpResponse.json(statsDto({ like_count: 9, dislike_count: 4 }));
        }),
      );
      expect(counts(result)).toEqual([5, 2]);
      act(() => result.current.react('dislike'));
      expect(counts(result)).toEqual([4, 3]);
      gate.resolve();
      await waitFor(() => expect(counts(result)).toEqual([9, 4]));
    });

    it('taking a like back lowers it, and a failure puts it back', async () => {
      const result = await liked();
      server.use(http.delete(`${API}/movies/1/reaction`, fail));
      act(() => result.current.react('like'));
      expect(counts(result)).toEqual([4, 2]);
      expect(await screen.findByText(/^Your reaction to Film 1 didn’t save/)).toBeInTheDocument();
      expect(counts(result)).toEqual([5, 2]);
      expect(result.current.mine?.reaction).toBe('like');
    });

    it('an answer to a rating does not undo a reaction still on its way', async () => {
      const result = await liked();
      const calls = ratingServer();
      const gate = deferred();
      server.use(
        http.put(`${API}/movies/1/reaction`, async () => {
          await gate.promise;
          return HttpResponse.json(statsDto({ like_count: 4, dislike_count: 3 }));
        }),
      );
      act(() => result.current.rate(8));
      act(() => result.current.react('dislike'));
      await waitFor(() => expect(calls).toHaveLength(1));
      // ratingServer says 0 likes and 0 dislikes; ours was one of the likes.
      act(() => calls[0].answer());
      await waitFor(() => expect(result.current.stats.ratingAvg).toBe(8));
      expect(counts(result)).toEqual([0, 1]);
      gate.resolve();
      await waitFor(() => expect(counts(result)).toEqual([4, 3]));
    });
  });

  it('reports a failed load instead of pretending there is nothing, and retries', async () => {
    signedIn();
    server.use(http.get(`${API}/movies/1/me`, fail));
    const { result } = renderHook(() => useFilmActivity(film(1)), { wrapper });
    await waitFor(() => expect(result.current.mineError).toBe(true));
    expect(result.current.mine).toBeNull();
    server.use(http.get(`${API}/movies/1/me`, () => HttpResponse.json({ ...NOTHING, rating: 5 })));
    act(() => result.current.retryMine());
    await waitFor(() => expect(result.current.mine?.rating).toBe(5));
  });
});
