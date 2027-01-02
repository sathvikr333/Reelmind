import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endSession } from '../../api/client';
import type { FilmActivity } from '../../hooks/useFilmActivity';
import { renderApp } from '../../test/render';
import { API, server } from '../../test/server';
import { Reviews } from './Reviews';

const saveReview = vi.fn(async () => {});
const activity = {
  signedIn: true,
  username: 'ada',
  mine: { rating: null, reaction: null, review: null, timesWatched: 0, lastWatchedOn: null },
  mineError: false,
  stats: { ratingAvg: null, ratingCount: 0, reviewCount: 0, likeCount: 0, dislikeCount: 0 },
  saveReview,
} as unknown as FilmActivity;
const open = () => renderApp(<Reviews movieId={1} movieTitle="Film" activity={activity} />);

beforeEach(() => {
  saveReview.mockClear();
  server.use(
    http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })),
    http.get(`${API}/movies/1/ratings`, () => HttpResponse.json({ counts: Array(10).fill(0) })),
  );
});
afterEach(() => endSession());

describe('the review form', () => {
  it('keeps a pasted text that is too long, and says by how much', async () => {
    open();
    const box = await screen.findByRole('textbox', { name: /write a review/i });
    await userEvent.click(box);
    await userEvent.paste('a'.repeat(5003));
    await userEvent.click(screen.getByRole('button', { name: 'Post review' }));
    expect(screen.getByRole('alert')).toHaveTextContent('That’s 3 characters too long.');
    expect(box).toHaveFocus();
    expect((box as HTMLTextAreaElement).value).toHaveLength(5003);
    expect(saveReview).not.toHaveBeenCalled();
  });

  it('is gone while writing reviews is switched off; reading stays', async () => {
    server.use(http.get(`${API}/features`, () => HttpResponse.json({ reviews: false })));
    open();
    expect(await screen.findByText(/writing reviews is switched off/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(await screen.findByText(/no reviews yet/i)).toBeInTheDocument();
  });
});
