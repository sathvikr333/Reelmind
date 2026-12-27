import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Cast } from '../components/Cast/Cast';
import { toMovie } from '../api/movies';
import { movieDto } from '../test/fixtures';
import { renderApp } from '../test/render';
import { API, server } from '../test/server';
import { ageOn, initials } from '../utils/format';
import { PersonPage } from './PersonPage';

const personDto = (extra: object = {}) => ({
  id: 6193,
  name: 'Leonardo DiCaprio',
  known_for: 'Acting',
  biography: 'An actor.',
  birthday: '1974-11-11',
  deathday: null,
  place_of_birth: 'Los Angeles, California, USA',
  profile_path: '/leo.jpg',
  films_total: 2,
  ...extra,
});

const creditDto = (id: number, extra: object = {}) => ({
  tmdb_id: id + 1000,
  title: `Film ${id}`,
  release_date: '2010-07-16',
  poster_path: null,
  vote_average: 7,
  character: `Role ${id}`,
  movie: movieDto(id),
  ...extra,
});

function serve(person: object | null, films: object[] = [creditDto(1), creditDto(2)]) {
  server.use(
    http.get(`${API}/people/6193`, () =>
      person ? HttpResponse.json(person) : HttpResponse.json({ detail: 'Person not found' }, { status: 404 }),
    ),
    http.get(`${API}/people/6193/films`, () => HttpResponse.json({ items: films, next_cursor: null })),
  );
}
const open = (id = '6193') => renderApp(<PersonPage />, { at: `/person/${id}`, path: '/person/:id' });

describe('actor page', () => {
  it('shows the photo, facts, biography and films that open their own page', async () => {
    serve(personDto());
    const { container } = open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Leonardo DiCaprio' })).toBeInTheDocument();
    expect(container.querySelector('.person__photo img')).toHaveAttribute(
      'src',
      'https://image.tmdb.org/t/p/h632/leo.jpg',
    );
    expect(screen.getByText('An actor.')).toBeInTheDocument();
    expect(screen.getByText('Los Angeles, California, USA')).toBeInTheDocument();
    expect(screen.getByText(/^11 November 1974 \(age \d+\)$/)).toBeInTheDocument();
    expect(screen.getByText('2 films')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /film 1/i })).toHaveAttribute('href', '/movie/1');
    expect(screen.getByText('as Role 1')).toBeInTheDocument();
    expect(document.title).toContain('Leonardo DiCaprio');
  });

  it('leaves out what TMDB does not know', async () => {
    const nothing = { known_for: null, biography: null, birthday: null, place_of_birth: null, profile_path: null };
    serve(personDto({ ...nothing, films_total: 0 }), []);
    const { container } = open();
    expect(await screen.findByText('No biography yet.')).toBeInTheDocument();
    expect(await screen.findByText('No films listed yet.')).toBeInTheDocument();
    expect(container.querySelector('dl')).toBeNull();
    expect(container.querySelector('.person__photo img')).toBeNull();
    expect(container.querySelector('.person__photo')).toHaveTextContent('LD');
    expect(screen.queryByText(/unknown|0 films/i)).not.toBeInTheDocument();
  });

  it('gives the age at death, not today’s', async () => {
    serve(personDto({ birthday: '1950-06-10', deathday: '2000-06-09' }));
    open();
    expect(await screen.findByText('10 June 1950')).toBeInTheDocument();
    expect(screen.getByText('9 June 2000 (aged 49)')).toBeInTheDocument();
  });

  it('opens and closes a long biography', async () => {
    serve(personDto({ biography: 'Long. '.repeat(120) }));
    open();
    const button = await screen.findByRole('button', { name: 'Read more' });
    const text = screen.getByText(/^Long/);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(text).toHaveClass('is-clamped');
    await userEvent.click(button);
    expect(text).not.toHaveClass('is-clamped');
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(text).toHaveClass('is-clamped');
  });

  it('loads a long filmography page by page, each film once', async () => {
    serve(personDto({ films_total: 45 }));
    const cursors: (string | null)[] = [];
    server.use(
      http.get(`${API}/people/6193/films`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        cursors.push(cursor);
        return HttpResponse.json(
          cursor
            ? { items: [creditDto(2), creditDto(3)], next_cursor: null }
            : { items: [creditDto(1), creditDto(2)], next_cursor: 'c2' },
        );
      }),
    );
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /film 3/i })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /film \d/i })).toHaveLength(3);
    expect(cursors).toEqual([null, 'c2']);
  });

  it('a film without a page of ours is shown but is not a link', async () => {
    serve(personDto(), [creditDto(5, { movie: null, release_date: null })]);
    open();
    expect(await screen.findByRole('heading', { name: 'Film 5' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /film 5/i })).not.toBeInTheDocument();
  });

  it('leads back to the film it was opened from', async () => {
    serve(personDto());
    server.use(
      http.get(`${API}/movies/1/cast`, () =>
        HttpResponse.json([{ person_id: 6193, name: 'Leonardo DiCaprio', character: null, profile_path: null }]),
      ),
    );
    const film = toMovie(movieDto(1, { title: 'Inception' }));
    renderApp(
      <Routes>
        <Route path="/" element={<Cast film={film} />} />
        <Route path="/person/:id" element={<PersonPage />} />
      </Routes>,
    );
    await userEvent.click(await screen.findByRole('link', { name: 'Leonardo DiCaprio' }));
    expect(await screen.findByRole('link', { name: 'Back to Inception' })).toHaveAttribute('href', '/movie/1');
  });

  it('opened directly, leads home', async () => {
    serve(personDto());
    open();
    expect(await screen.findByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
  });

  it('says when there is no such person', async () => {
    serve(null);
    open();
    expect(await screen.findByText('No such person')).toBeInTheDocument();
  });

  it('does not ask the server about an address that is not a number', async () => {
    open('abc');
    expect(await screen.findByText('No such person')).toBeInTheDocument();
  });

  it('can be retried after a failure, and the films separately', async () => {
    let down = true;
    let filmsDown = true;
    const fail = () => HttpResponse.json({ detail: 'x', code: 'person_unavailable' }, { status: 503 });
    server.use(
      http.get(`${API}/people/6193`, () => (down ? fail() : HttpResponse.json(personDto()))),
      http.get(`${API}/people/6193/films`, () =>
        filmsDown ? fail() : HttpResponse.json({ items: [creditDto(1)], next_cursor: null }),
      ),
    );
    open();
    expect(await screen.findByText('Could not load this person.')).toBeInTheDocument();
    down = false;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Could not load the filmography.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    filmsDown = false;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('link', { name: /film 1/i })).toBeInTheDocument();
  });
});

describe('cast on the film page', () => {
  const film = toMovie(movieDto(1, { title: 'Inception', top_cast: ['Leonardo DiCaprio', 'Tom Hardy'] }));
  const serveCast = (cast: object[]) => server.use(http.get(`${API}/movies/1/cast`, () => HttpResponse.json(cast)));
  const leo = { person_id: 6193, name: 'Leonardo DiCaprio', character: 'Cobb', profile_path: '/leo.jpg' };

  it('photo and name are one link to the actor', async () => {
    serveCast([leo, { person_id: 2, name: 'Tom Hardy', character: null, profile_path: null }]);
    const { container } = renderApp(<Cast film={film} />);
    const link = await screen.findByRole('link', { name: 'Leonardo DiCaprio as Cobb' });
    expect(link).toHaveAttribute('href', '/person/6193');
    expect(link.querySelector('img')).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w185/leo.jpg');
    const other = screen.getByRole('link', { name: 'Tom Hardy' });
    expect(within(other).getByText('TH')).toBeInTheDocument();
    // A photo that fails to load is replaced by initials too.
    fireEvent.error(container.querySelector('img')!);
    expect(within(link).getByText('LD')).toBeInTheDocument();
  });

  it('falls back to the stored names when the photos cannot be loaded', async () => {
    server.use(http.get(`${API}/movies/1/cast`, () => new HttpResponse(null, { status: 503 })));
    renderApp(<Cast film={film} />);
    expect(await screen.findByText('Tom Hardy')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows no section when nobody is known', async () => {
    serveCast([]);
    renderApp(<Cast film={{ ...film, cast: [] }} />);
    expect(screen.getByRole('heading', { name: 'Cast' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument());
  });
});

describe('helpers', () => {
  it('initials', () => {
    expect(['Leonardo DiCaprio', 'Zendaya', ' ', 'Robert De Niro'].map(initials)).toEqual(['LD', 'Z', '', 'RD']);
  });
  it('age', () => {
    expect(ageOn('1974-11-11', '2026-11-10')).toBe(51);
    expect(ageOn('1974-11-11', '2026-11-11')).toBe(52);
  });
});
