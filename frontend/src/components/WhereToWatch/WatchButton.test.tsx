import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { MovieDetailsPage } from '../../pages/MovieDetailsPage';
import { deferred, movieDto } from '../../test/fixtures';
import { renderApp } from '../../test/render';
import { API, server } from '../../test/server';

const TITLE = 'https://www.netflix.com/title/70131314';
const SEARCH = 'https://tv.apple.com/in/search?term=Film';
const platform = (id: number, name: string, url: string | null = null, url_kind: string | null = null) => ({
  id,
  name,
  logo_path: `/${id}.png`,
  url,
  url_kind,
});
const netflix = platform(8, 'Netflix', TITLE, 'film');
const apple = platform(2, 'Apple TV', SEARCH, 'search');
const google = platform(3, 'Google Play');

const dto = (region: string, lists: object) => ({
  region,
  link: null,
  stream: [],
  free: [],
  ads: [],
  rent: [],
  buy: [],
  regions: ['IN', 'US'],
  ...lists,
});

/** The film page, with these listings. Returns the countries asked for. */
function filmPage(answer: (region: string) => object | Promise<object>) {
  const asked: string[] = [];
  server.use(
    http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1, { trailer_key: 'abc' }))),
    http.get(`${API}/movies/1/cast`, () => HttpResponse.json([])),
    http.get(`${API}/movies/1/similar`, () => HttpResponse.json([])),
    http.get(`${API}/movies/1/ratings`, () => HttpResponse.json({ counts: Array(10).fill(0) })),
    http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })),
    http.get(`${API}/movies/1/providers`, async ({ request }) => {
      const region = new URL(request.url).searchParams.get('region') ?? '';
      asked.push(region);
      return HttpResponse.json(dto(region, await answer(region)));
    }),
  );
  renderApp(<MovieDetailsPage />, { at: '/movie/1', path: '/movie/:id' });
  return { asked, user: userEvent.setup() };
}

const prefer = (id: number, name: string) =>
  localStorage.setItem('reelmind.watchPlatform', JSON.stringify({ id, name }));
const action = () => document.querySelector<HTMLElement>('.watch-action')!;
const logos = () => action().querySelectorAll('.watch__logo');
const otherWays = () => screen.findByRole('button', { name: 'Other ways to watch' });

describe('the watch button', () => {
  it('comes first, works while loading, and shares its one request with the dialog', async () => {
    const gate = deferred();
    const { asked, user } = filmPage(async () => {
      await gate.promise;
      return { stream: [netflix], rent: [apple] };
    });
    const button = await screen.findByRole('button', { name: 'Watch movie' });
    expect(button).toHaveClass('btn--primary');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(action().parentElement!.firstElementChild).toBe(action());
    expect(logos()).toHaveLength(0);

    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Where to watch Film 1' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Loading watch options…');
    gate.resolve();
    await within(dialog).findByRole('link', { name: /netflix/i });
    expect(asked).toEqual(['IN']);
  });

  it('after a failure it still opens the dialog, where a retry updates both', async () => {
    let fail = true;
    const { user } = filmPage(() => ({ stream: [netflix] }));
    server.use(
      http.get(`${API}/movies/1/providers`, () =>
        fail ? HttpResponse.json({ detail: 'no' }, { status: 503 }) : HttpResponse.json(dto('IN', { stream: [netflix] })),
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Watch movie' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load where to watch.');
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Prefer Netflix' });
    expect(within(action()).getByRole('link')).toHaveAttribute('href', TITLE);
  });

  it.each([
    ['film', netflix, 'Watch on Netflix (opens in a new tab)', TITLE],
    ['search', apple, 'Find on Apple TV (opens in a new tab)', SEARCH],
  ])('one platform with a %s address: a link to it, plus the dialog', async (_, only, name, href) => {
    const { user } = filmPage(() => ({ rent: [only], buy: [only] }));
    const link = await screen.findByRole('link', { name });
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(logos()).toHaveLength(1);
    await user.click(await otherWays());
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('one platform without an address: opens the dialog', async () => {
    filmPage(() => ({ stream: [google] }));
    await waitFor(() => expect(logos()).toHaveLength(1));
    expect(within(action()).getByRole('button', { name: 'Watch movie' })).toBeInTheDocument();
    expect(within(action()).queryByRole('link')).not.toBeInTheDocument();
  });

  it('several platforms: up to three logos and how many more', async () => {
    const { user } = filmPage(() => ({
      stream: [netflix, apple, google],
      // Apple TV again: counted once.
      rent: [apple, platform(4, 'Plex'), platform(5, 'Tubi')],
    }));
    await waitFor(() => expect(logos()).toHaveLength(3));
    expect(action()).toHaveTextContent('+2');
    // The logos and the count are decoration: the name stays plain.
    const button = within(action()).getByRole('button', { name: 'Watch movie' });
    expect(within(action()).queryByRole('link')).not.toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('several platforms: links to the preferred one', async () => {
    prefer(2, 'Apple TV');
    filmPage(() => ({ stream: [netflix, apple] }));
    expect(await screen.findByRole('link', { name: /^Find on Apple TV/ })).toHaveAttribute('href', SEARCH);
  });

  it('a preferred platform without an address gives the chooser', async () => {
    prefer(3, 'Google Play');
    filmPage(() => ({ stream: [netflix, google] }));
    await waitFor(() => expect(logos()).toHaveLength(2));
    expect(within(action()).queryByRole('link')).not.toBeInTheDocument();
  });

  it('choosing a platform in the dialog changes the button, which still gets the focus back', async () => {
    const { user } = filmPage(() => ({ stream: [netflix, apple] }));
    await waitFor(() => expect(logos()).toHaveLength(2));
    await user.click(within(action()).getByRole('button', { name: 'Watch movie' }));
    await user.click(await screen.findByRole('button', { name: 'Prefer Netflix' }));
    expect(within(action()).getByRole('link', { name: /^Watch on Netflix/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await otherWays()).toHaveFocus();
  });

  it('none listed: a quieter button, and another country can be picked', async () => {
    const { asked, user } = filmPage((region) => (region === 'US' ? { stream: [netflix] } : {}));
    const button = await screen.findByRole('button', { name: 'Where to watch' });
    expect(button).toHaveClass('btn--ghost');
    expect(button).not.toHaveClass('btn--primary');
    await user.click(button);
    expect(await screen.findByText(/^Not listed in India\./)).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Country' }), 'US');
    await screen.findByRole('button', { name: 'Prefer Netflix' });
    expect(within(action()).getByRole('link', { name: /^Watch on Netflix/ })).toBeInTheDocument();
    expect(asked).toEqual(['IN', 'US']);
  });

  it('a logo that fails to load becomes the first letter', async () => {
    filmPage(() => ({ stream: [netflix] }));
    await screen.findByRole('link', { name: /^Watch on Netflix/ });
    fireEvent.error(action().querySelector('img')!);
    expect(action().querySelector('img')).toBeNull();
    expect(logos()[0]).toHaveTextContent('N');
  });
});
