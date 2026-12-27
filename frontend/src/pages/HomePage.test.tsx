import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { movieDto } from '../test/fixtures';
import { renderApp } from '../test/render';
import { API, server } from '../test/server';
import { HomePage } from './HomePage';

function catalogue() {
  const genres: (string | null)[] = [];
  server.use(
    http.get(`${API}/movies`, ({ request }) => {
      const genre = new URL(request.url).searchParams.get('genre');
      if (genre) genres.push(genre);
      const items = genre ? [movieDto(genre === 'Drama' ? 7 : 8)] : [];
      return HttpResponse.json({ items, total: items.length, limit: 20, offset: 0 });
    }),
  );
  return genres;
}

describe('favourite genres on the home page', () => {
  it('adds a row built from them', async () => {
    localStorage.setItem('reelmind.preferences', JSON.stringify({ favouriteGenres: ['Drama', 'Horror'] }));
    const asked = catalogue();
    renderApp(<HomePage />);
    expect(await screen.findByRole('heading', { name: 'For you: Drama, Horror' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /film 7/i })).toBeInTheDocument();
    expect(asked).toEqual(['Drama', 'Horror']);
  });

  it('adds nothing when none are chosen', async () => {
    const asked = catalogue();
    renderApp(<HomePage />);
    expect(await screen.findByRole('heading', { name: 'Popular' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /for you/i })).not.toBeInTheDocument();
    expect(asked).toEqual([]);
  });
});
