import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSearchFilters } from '../../hooks/useSearchFilters';
import { movieDto } from '../../test/fixtures';
import { renderApp } from '../../test/render';
import { API, server } from '../../test/server';
import { SearchResults } from './SearchResults';

/** Like the home page: results only while there is a search. */
function Home() {
  const { hasFilters } = useSearchFilters();
  return (
    <main id="main" tabIndex={-1}>
      {hasFilters && <SearchResults />}
    </main>
  );
}

let asked: URLSearchParams;
beforeEach(() => {
  server.use(
    http.get(`${API}/genres`, () => HttpResponse.json(['Action', 'Drama'])),
    http.get(`${API}/movies`, ({ request }) => {
      asked = new URL(request.url).searchParams;
      return HttpResponse.json({ items: [movieDto(1)], total: 1, limit: 60, offset: 0 });
    }),
  );
});

describe('filters on the results page', () => {
  it('narrow the search; Reset keeps the words and the focus', async () => {
    renderApp(<Home />, { at: '/?q=dune' });
    const toggle = screen.getByRole('button', { name: 'Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    await userEvent.click(await screen.findByRole('button', { name: 'Drama' }));
    await waitFor(() => expect(asked.get('genre')).toBe('Drama'));
    expect(toggle).toHaveTextContent('Filters (1)');

    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(toggle).toHaveFocus();
    await waitFor(() => expect(asked.get('genre')).toBeNull());
    expect(asked.get('q')).toBe('dune');
  });

  it('removing the last one leaves the results without losing your place', async () => {
    renderApp(<Home />, { at: '/?genre=Drama' });
    await userEvent.click(screen.getByRole('button', { name: 'Filters (1)' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Drama' }));
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
  });
});
