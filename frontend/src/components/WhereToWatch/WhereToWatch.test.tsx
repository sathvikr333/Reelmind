import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { safeWatchLink } from '../../api/providers';
import { MovieDetailsPage } from '../../pages/MovieDetailsPage';
import { deferred, movieDto } from '../../test/fixtures';
import { renderApp } from '../../test/render';
import { API, server } from '../../test/server';
import { WhereToWatch } from './WhereToWatch';

const LINK = 'https://www.themoviedb.org/movie/27205-inception/watch?locale=IN';
const platform = (id: number, name: string, logo_path: string | null = `/${id}.png`) => ({ id, name, logo_path });
const netflix = platform(8, 'Netflix');
const apple = platform(2, 'Apple TV');
const google = platform(3, 'Google Play');

const dto = (extra: object = {}) => ({
  region: 'IN',
  link: LINK,
  stream: [netflix],
  free: [],
  ads: [],
  rent: [],
  buy: [],
  regions: ['GB', 'IN', 'US'],
  ...extra,
});

/** Answers every providers request and records the countries asked for. */
function api(answer: (region: string) => object = () => ({})) {
  const asked: string[] = [];
  server.use(
    http.get(`${API}/movies/1/providers`, ({ request }) => {
      const region = new URL(request.url).searchParams.get('region') ?? '';
      asked.push(region);
      return HttpResponse.json(dto({ region, ...answer(region) }));
    }),
  );
  return asked;
}

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <WhereToWatch movieId={1} title="Inception" open={open} onClose={() => setOpen(false)} />
    </>
  );
}

async function openSheet() {
  const user = userEvent.setup();
  const view = render(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Opener' }));
  return { user, ...view };
}

const row = (name: RegExp) => screen.findByRole('button', { name });
const section = (name: string) => screen.getByRole('region', { name });
const country = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Country' });

describe('where to watch: the dialog', () => {
  it('asks for nothing until it is opened', async () => {
    const asked = api();
    const user = userEvent.setup();
    render(<Harness />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    await row(/netflix/i);
    expect(asked).toEqual(['IN']);
    expect(screen.getByRole('dialog', { name: 'Where to watch Inception' })).toBeInTheDocument();
  });

  it('says it is loading, then how many platforms are listed', async () => {
    const gate = deferred();
    server.use(
      http.get(`${API}/movies/1/providers`, async () => {
        await gate.promise;
        return HttpResponse.json(dto());
      }),
    );
    await openSheet();
    expect(screen.getByRole('status')).toHaveTextContent('Loading watch options…');
    gate.resolve();
    await row(/netflix/i);
    expect(screen.getByRole('status')).toHaveTextContent('1 platform listed in India.');
  });

  it('groups by how you pay, in order, with rent and buy merged into one row', async () => {
    api(() => ({ free: [platform(4, 'Plex')], ads: [platform(5, 'Tubi')], rent: [apple, google], buy: [apple] }));
    await openSheet();
    await row(/netflix/i);

    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'With a subscription',
      'Free',
      'Rent or buy',
    ]);
    expect(section('With a subscription')).toHaveTextContent('Included if you already subscribe.');
    expect(within(section('With a subscription')).getByRole('button')).toHaveTextContent('Stream');
    expect(section('Free')).toHaveTextContent('No subscription needed. Some have ads.');
    expect(within(section('Free')).getByRole('button', { name: /plex/i })).toHaveTextContent('Free');
    expect(within(section('Free')).getByRole('button', { name: /tubi/i })).toHaveTextContent('Free with ads');
    const paid = section('Rent or buy');
    expect(paid).toHaveTextContent('You pay for this film.');
    expect(within(paid).getAllByRole('button')).toHaveLength(2);
    const appleRow = within(paid).getByRole('button', { name: /apple tv/i });
    expect(within(appleRow).getByText('Rent')).toBeInTheDocument();
    expect(within(appleRow).getByText('Buy')).toBeInTheDocument();
    expect(screen.getByText('Availability data from JustWatch.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('5 platforms listed in India.');
  });

  it('leaves out empty sections', async () => {
    api();
    await openSheet();
    await row(/netflix/i);
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(1);
  });

  it('has one honest link to the TMDB page, in a new tab', async () => {
    api();
    await openSheet();
    const link = await screen.findByRole('link', { name: 'Open watch page on TMDB (new tab)' });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(link).toHaveAttribute('href', LINK);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAccessibleDescription(
      "We don't have direct links to each service. TMDB's page lists them and links on.",
    );
  });

  it.each([null, 'javascript:alert(1)', 'https://themoviedb.org.evil.test/watch'])(
    'shows no link for %s',
    async (link) => {
      api(() => ({ link }));
      await openSheet();
      await row(/netflix/i);
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(
        screen.getByText("No watch page link for India. Search for the film in the service's own app or site."),
      ).toBeInTheDocument();
    },
  );

  it('closes on Escape and gives focus back to the opener', async () => {
    api();
    const { user } = await openSheet();
    await row(/netflix/i);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
  });
});

describe('where to watch: preferred platform', () => {
  it('pick names it in the action, unpick clears it', async () => {
    api(() => ({ rent: [apple] }));
    const { user } = await openSheet();
    const apples = await row(/apple tv/i);
    expect(apples).toHaveAttribute('aria-pressed', 'false');
    await user.click(apples);
    expect(apples).toHaveAttribute('aria-pressed', 'true');
    expect(apples).toHaveTextContent('Preferred');
    expect(screen.getByRole('link', { name: 'Find Apple TV on TMDB (new tab)' })).toHaveAccessibleDescription(
      "This opens TMDB's page for the film, not Apple TV itself. Choose Apple TV there.",
    );
    expect(JSON.parse(localStorage.getItem('reelmind.watchPlatform')!)).toEqual({ id: 2, name: 'Apple TV' });

    await user.click(apples);
    expect(apples).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('link', { name: 'Open watch page on TMDB (new tab)' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('reelmind.watchPlatform')!)).toBeNull();
  });

  it('does not reorder on click, but puts it first the next time', async () => {
    api(() => ({ stream: [netflix, google] }));
    const { user } = await openSheet();
    const names = () =>
      within(section('With a subscription'))
        .getAllByRole('button')
        .map((b) => b.querySelector('.watch__name')?.textContent);
    await user.click(await row(/google play/i));
    expect(names()).toEqual(['Netflix', 'Google Play']);
    expect(screen.getByRole('button', { name: /google play/i })).toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    await row(/google play/i);
    expect(names()).toEqual(['Google Play', 'Netflix']);
    expect(screen.getByRole('button', { name: /google play/i })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says when the saved platform is not listed here', async () => {
    localStorage.setItem('reelmind.watchPlatform', JSON.stringify({ id: 99, name: 'Mubi' }));
    api();
    await openSheet();
    await row(/netflix/i);
    expect(screen.getByText("Mubi, your preferred platform, isn't listed for this film in India.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open watch page on TMDB (new tab)' })).toBeInTheDocument();
  });
});

describe('where to watch: country', () => {
  it('changing it asks again, is remembered, and keeps the select', async () => {
    const asked = api((region) => (region === 'US' ? { stream: [apple] } : {}));
    const { user } = await openSheet();
    await row(/netflix/i);
    const select = country();
    expect([...select.options].map((o) => o.textContent)).toEqual(['India', 'United Kingdom', 'United States']);

    await user.selectOptions(select, 'US');
    expect(country()).toBe(select);
    expect(select).toHaveFocus();
    expect(select.options).toHaveLength(3);
    await row(/apple tv/i);
    expect(screen.queryByRole('button', { name: /netflix/i })).not.toBeInTheDocument();
    expect(asked).toEqual(['IN', 'US']);
    expect(JSON.parse(localStorage.getItem('reelmind.watchCountry')!)).toBe('US');
  });

  it.each([
    ['not json', '{oops'],
    ['wrong types', '42'],
  ])('ignores stored values that are %s', async (_, raw) => {
    localStorage.setItem('reelmind.watchCountry', raw);
    localStorage.setItem('reelmind.watchPlatform', raw);
    const asked = api();
    await openSheet();
    expect(await row(/netflix/i)).toHaveAttribute('aria-pressed', 'false');
    expect(asked).toEqual(['IN']);
  });

  it.each([
    ['"india"', '{"id":"8","name":"Netflix"}'],
    ['["IN"]', '{"id":8}'],
  ])('ignores a badly shaped country %s and platform %s', async (storedCountry, storedPlatform) => {
    localStorage.setItem('reelmind.watchCountry', storedCountry);
    localStorage.setItem('reelmind.watchPlatform', storedPlatform);
    const asked = api();
    await openSheet();
    expect(await row(/netflix/i)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(/your preferred platform/)).not.toBeInTheDocument();
    expect(asked).toEqual(['IN']);
  });

  it('copes with a country code that has no name', async () => {
    api(() => ({ regions: ['IN', 'ZZZ'] }));
    await openSheet();
    await row(/netflix/i);
    expect([...country().options].map((o) => o.value)).toContain('ZZZ');
  });

  it('empty here but listed elsewhere', async () => {
    api(() => ({ link: null, stream: [], regions: ['US'] }));
    await openSheet();
    expect(
      await screen.findByText(
        "Not listed in India. It's listed in other countries; pick one above to see. That doesn't mean you can watch it from here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No watch page link/)).not.toBeInTheDocument();
    expect(country()).toHaveValue('IN');
  });

  it('empty everywhere', async () => {
    api(() => ({ link: null, stream: [], regions: [] }));
    await openSheet();
    expect(await screen.findByText('No watch listings for this film yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('where to watch: failures', () => {
  it('a 503 offers a retry, which keeps focus inside the dialog', async () => {
    server.use(
      http.get(
        `${API}/movies/1/providers`,
        () => HttpResponse.json({ detail: 'Unavailable', code: 'providers_unavailable' }, { status: 503 }),
        { once: true },
      ),
    );
    const { user } = await openSheet();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load where to watch.');
    api();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(country()).toHaveFocus();
    await row(/netflix/i);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(country()).toHaveFocus();
  });

  it('shows the first letter for a missing or broken logo', async () => {
    api(() => ({ stream: [netflix, platform(9, 'Zee5', null)] }));
    await openSheet();
    const zee = await row(/zee5/i);
    expect(zee.querySelector('img')).toBeNull();
    expect(zee.querySelector('.watch__logo')).toHaveTextContent('Z');

    const net = screen.getByRole('button', { name: /netflix/i });
    const image = net.querySelector('img')!;
    expect(image).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w92/8.png');
    expect(image).toHaveAttribute('alt', '');
    fireEvent.error(image);
    expect(net.querySelector('img')).toBeNull();
    expect(net.querySelector('.watch__logo')).toHaveTextContent('N');
  });
});

describe('the link check', () => {
  it.each([
    [LINK, LINK],
    ['https://themoviedb.org/movie/1/watch', 'https://themoviedb.org/movie/1/watch'],
    ['http://www.themoviedb.org/movie/1/watch', null],
    ['https://evil.test/?https://www.themoviedb.org', null],
    ['https://www.themoviedb.org@evil.test/', null],
    ['/movie/1/watch', null],
    [null, null],
    [42, null],
  ])('%s', (input, expected) => {
    expect(safeWatchLink(input)).toBe(expected);
  });
});

describe('the film page', () => {
  it('puts "Watch movie" first and opens the dialog without asking before', async () => {
    const asked = api();
    const scroll = vi.spyOn(window, 'scrollTo');
    server.use(
      http.get(`${API}/movies/1`, () => HttpResponse.json(movieDto(1, { trailer_key: 'abc' }))),
      http.get(`${API}/movies/1/similar`, () => HttpResponse.json([])),
      http.get(`${API}/movies/1/ratings`, () => HttpResponse.json({ counts: Array(10).fill(0) })),
      http.get(`${API}/movies/1/reviews`, () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })),
    );
    const user = userEvent.setup();
    renderApp(<MovieDetailsPage />, { at: '/movie/1', path: '/movie/:id' });

    const watch = await screen.findByRole('button', { name: 'Watch movie' });
    expect(watch).toHaveClass('btn--primary');
    expect(watch).toHaveAttribute('aria-haspopup', 'dialog');
    expect(watch.parentElement!.firstElementChild).toBe(watch);
    expect(screen.getByRole('button', { name: 'Watch trailer' })).toHaveClass('btn--ghost');
    expect(asked).toEqual([]);

    await user.click(watch);
    expect(await screen.findByRole('dialog', { name: 'Where to watch Film 1' })).toBeInTheDocument();
    await row(/netflix/i);
    expect(asked).toEqual(['IN']);
    scroll.mockRestore();
  });
});
