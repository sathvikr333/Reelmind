import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { safePlatformUrl } from '../../api/providers';
import { deferred } from '../../test/fixtures';
import { API, server } from '../../test/server';
import { useWatchOptions } from './useWatchOptions';
import { WhereToWatch } from './WhereToWatch';

const TITLE = 'https://www.netflix.com/title/70131314';
const SEARCH = 'https://tv.apple.com/in/search?term=Inception';
const platform = (id: number, name: string, extra: object = {}) => ({
  id,
  name,
  logo_path: `/${id}.png` as string | null,
  url: null as string | null,
  url_kind: null as string | null,
  ...extra,
});
const netflix = platform(8, 'Netflix', { url: TITLE, url_kind: 'film' });
const apple = platform(2, 'Apple TV', { url: SEARCH, url_kind: 'search' });
const google = platform(3, 'Google Play');

const dto = (extra: object = {}) => ({
  region: 'IN',
  link: 'https://www.themoviedb.org/movie/27205-inception/watch?locale=IN',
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
  const watch = useWatchOptions(1);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <WhereToWatch title="Inception" watch={watch} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

async function openSheet() {
  const user = userEvent.setup();
  const view = render(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Opener' }));
  return { user, ...view };
}

/** The "Prefer" toggle: every row has one, with or without a link. */
const row = (name: string) => screen.findByRole('button', { name: `Prefer ${name}` });
const names = (region: string) =>
  [...section(region).querySelectorAll('.watch__name')].map((element) => element.textContent);
const section = (name: string) => screen.getByRole('region', { name });
const country = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Country' });

describe('where to watch: the dialog', () => {
  it('opening and reopening it never asks for the same country twice', async () => {
    const asked = api();
    const { user } = await openSheet();
    await row('Netflix');
    expect(screen.getByRole('dialog', { name: 'Where to watch Inception' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    await row('Netflix');
    expect(asked).toEqual(['IN']);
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
    await row('Netflix');
    expect(screen.getByRole('status')).toHaveTextContent('1 platform listed in India.');
  });

  it('groups by how you pay, in order, with rent and buy merged into one row', async () => {
    api(() => ({ free: [platform(4, 'Plex')], ads: [platform(5, 'Tubi')], rent: [apple, google], buy: [apple] }));
    await openSheet();
    await row('Netflix');

    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'With a subscription',
      'Free',
      'Rent or buy',
    ]);
    expect(section('With a subscription')).toHaveTextContent('Included if you already subscribe.');
    expect(section('With a subscription')).toHaveTextContent('NetflixStream');
    expect(section('Free')).toHaveTextContent('No subscription needed. Some have ads.');
    expect(section('Free')).toHaveTextContent('PlexFree');
    expect(section('Free')).toHaveTextContent('TubiFree with ads');
    const paid = section('Rent or buy');
    expect(paid).toHaveTextContent('You pay for this film.');
    expect(names('Rent or buy')).toEqual(['Apple TV', 'Google Play']);
    const appleRow = within(paid).getByRole('link', { name: /apple tv/i });
    expect(within(appleRow).getByText('Rent')).toBeInTheDocument();
    expect(within(appleRow).getByText('Buy')).toBeInTheDocument();
    expect(screen.getByText('Availability data from JustWatch, links from Wikidata.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('5 platforms listed in India.');
  });

  it('leaves out empty sections', async () => {
    api();
    await openSheet();
    await row('Netflix');
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(1);
  });

  it('links each row to the service itself, in a new tab, and never to TMDB', async () => {
    api(() => ({ stream: [netflix, apple, google] }));
    await openSheet();
    const film = await screen.findByRole('link', { name: /^Netflix ?Stream ?Watch \(opens in a new tab\)$/ });
    expect(film).toHaveAttribute('href', TITLE);
    const search = screen.getByRole('link', { name: /^Apple TV ?Stream ?Search there \(opens in a new tab\)$/ });
    expect(search).toHaveAttribute('href', SEARCH);
    for (const link of [film, search]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      // The toggle is beside the link, never inside it.
      expect(within(link).queryByRole('button')).not.toBeInTheDocument();
    }
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(screen.getByText('No direct link')).toBeInTheDocument();
    expect(screen.queryByText(/TMDB/)).not.toBeInTheDocument();
  });

  it('puts film pages before searches before rows without a link', async () => {
    api(() => ({ stream: [google, apple, netflix] }));
    await openSheet();
    await row('Netflix');
    expect(names('With a subscription')).toEqual(['Netflix', 'Apple TV', 'Google Play']);
  });

  it.each([
    ['only film pages', [netflix], null],
    ['a search', [netflix, apple], '“Search there” opens the service’s own search, because we don’t have the film’s exact page.'],
    ['no link', [google], 'For “No direct link”, look for the film in that service’s app or site.'],
    [
      'both',
      [apple, google],
      '“Search there” opens the service’s own search. For “No direct link”, look for the film in that service’s app or site.',
    ],
  ])('the note for %s', async (_, stream, note) => {
    api(() => ({ stream }));
    const { baseElement } = await openSheet();
    await screen.findByText(/links from Wikidata/);
    expect(baseElement.querySelector('.watch__note')?.textContent ?? null).toBe(note);
  });

  it.each([
    ['fields missing from an older API', { id: 8, name: 'Netflix', logo_path: null }],
    ['an unsafe address', platform(8, 'Netflix', { url: 'javascript:alert(1)', url_kind: 'film' })],
  ])('shows no link for %s', async (_, only) => {
    api(() => ({ stream: [only] }));
    await openSheet();
    await row('Netflix');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('No direct link')).toBeInTheDocument();
  });

  it('closes on Escape and gives focus back to the opener', async () => {
    api();
    const { user } = await openSheet();
    await row('Netflix');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
  });
});

describe('where to watch: preferred platform', () => {
  it('is a toggle: on is remembered, off clears it', async () => {
    api(() => ({ rent: [apple] }));
    const { user } = await openSheet();
    const apples = await row('Apple TV');
    expect(apples).toHaveAttribute('aria-pressed', 'false');
    await user.click(apples);
    expect(apples).toHaveAttribute('aria-pressed', 'true');
    expect(JSON.parse(localStorage.getItem('reelmind.watchPlatform')!)).toEqual({ id: 2, name: 'Apple TV' });

    await user.click(apples);
    expect(apples).toHaveAttribute('aria-pressed', 'false');
    expect(JSON.parse(localStorage.getItem('reelmind.watchPlatform')!)).toBeNull();
  });

  it('does not reorder on click, but puts it first the next time', async () => {
    api(() => ({ stream: [netflix, apple, google] }));
    const { user } = await openSheet();
    await user.click(await row('Google Play'));
    expect(names('With a subscription')).toEqual(['Netflix', 'Apple TV', 'Google Play']);
    expect(screen.getByRole('button', { name: /google play/i })).toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    await row('Google Play');
    expect(names('With a subscription')).toEqual(['Google Play', 'Netflix', 'Apple TV']);
    expect(screen.getByRole('button', { name: /google play/i })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says when the saved platform is not listed here', async () => {
    localStorage.setItem('reelmind.watchPlatform', JSON.stringify({ id: 99, name: 'Mubi' }));
    api();
    await openSheet();
    await row('Netflix');
    expect(screen.getByText("Mubi, your preferred platform, isn't listed for this film in India.")).toBeInTheDocument();
  });
});

describe('where to watch: country', () => {
  it('changing it asks again, is remembered, and keeps the select', async () => {
    const asked = api((region) => (region === 'US' ? { stream: [apple] } : {}));
    const { user } = await openSheet();
    await row('Netflix');
    const select = country();
    expect([...select.options].map((o) => o.textContent)).toEqual(['India', 'United Kingdom', 'United States']);

    await user.selectOptions(select, 'US');
    expect(country()).toBe(select);
    expect(select).toHaveFocus();
    expect(select.options).toHaveLength(3);
    await row('Apple TV');
    expect(screen.queryByRole('button', { name: /netflix/i })).not.toBeInTheDocument();
    expect(asked).toEqual(['IN', 'US']);
    await user.selectOptions(select, 'IN');
    await row('Netflix');
    expect(asked).toEqual(['IN', 'US']);
    await user.selectOptions(select, 'US');
    await row('Apple TV');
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
    expect(await row('Netflix')).toHaveAttribute('aria-pressed', 'false');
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
    expect(await row('Netflix')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(/your preferred platform/)).not.toBeInTheDocument();
    expect(asked).toEqual(['IN']);
  });

  it('copes with a country code that has no name', async () => {
    api(() => ({ regions: ['IN', 'ZZZ'] }));
    await openSheet();
    await row('Netflix');
    expect([...country().options].map((o) => o.value)).toContain('ZZZ');
  });

  it('empty here but listed elsewhere', async () => {
    api(() => ({ stream: [], regions: ['US'] }));
    await openSheet();
    expect(
      await screen.findByText(
        "Not listed in India. It's listed in other countries; pick one above to see. That doesn't mean you can watch it from here.",
      ),
    ).toBeInTheDocument();
    expect(country()).toHaveValue('IN');
  });

  it('empty everywhere', async () => {
    api(() => ({ stream: [], regions: [] }));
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
    await row('Netflix');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(country()).toHaveFocus();
  });

  it('shows the first letter for a missing or broken logo', async () => {
    api(() => ({ stream: [netflix, platform(9, 'Zee5', { logo_path: null })] }));
    await openSheet();
    const card = async (name: string) => (await row(name)).parentElement!;
    const zee = await card('Zee5');
    expect(zee.querySelector('img')).toBeNull();
    expect(zee.querySelector('.watch__logo')).toHaveTextContent('Z');

    const net = await card('Netflix');
    const image = net.querySelector('img')!;
    expect(image).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w92/8.png');
    expect(image).toHaveAttribute('alt', '');
    fireEvent.error(image);
    expect(net.querySelector('img')).toBeNull();
    expect(net.querySelector('.watch__logo')).toHaveTextContent('N');
  });
});

describe('the address check', () => {
  it.each([
    TITLE,
    SEARCH,
    'https://www.primevideo.com/detail/x',
    'https://www.amazon.com/gp/video/detail/x',
    'https://www.hotstar.com/in/movies/x',
    'https://mubi.com/films/x',
    'https://www.youtube.com/results?search_query=x',
    'https://play.google.com/store/search?q=x&c=movies',
    'https://www.hoichoi.tv/movies/x',
  ])('keeps %s', (url) => {
    expect(safePlatformUrl(url, 'film')).toEqual({ url, urlKind: 'film' });
  });

  it.each([
    ['javascript:alert(1)'],
    ['data:text/html,x'],
    ['http://www.netflix.com/title/1'],
    ['https://www.netflix.com.evil.test/title/1'],
    ['https://evil.test/?https://www.netflix.com'],
    ['https://www.netflix.com@evil.test/'],
    ['https://user@www.netflix.com/title/1'],
    ['https://user:pass@www.netflix.com/title/1'],
    ['https://www.netflix.com:8443/title/1'],
    ['https://www.themoviedb.org/movie/1/watch'],
    ['/title/1'],
    [''],
    [null],
    [undefined],
    [42],
  ])('drops %s', (url) => {
    expect(safePlatformUrl(url, 'film')).toEqual({ url: null, urlKind: null });
  });

  it.each([null, undefined, 'app'])('drops a good address of unknown kind %s', (kind) => {
    expect(safePlatformUrl(TITLE, kind)).toEqual({ url: null, urlKind: null });
  });
});
