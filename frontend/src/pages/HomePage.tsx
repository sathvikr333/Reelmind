import { useEffect } from 'react';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { Hero } from '../components/Hero/Hero';
import { MovieRow } from '../components/MovieRow/MovieRow';
import type { CardVariant } from '../components/MovieCard/MovieCard';
import { SearchResults } from '../components/SearchResults/SearchResults';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { getPopular, getRecentlyReleased, getTopRated, getTrending, getUpcoming, searchMovies } from '../api/movies';
import { usePreferences } from '../context/preferencesContext';
import { useSearchFilters } from '../hooks/useSearchFilters';
import { useAsync, type AsyncState } from '../hooks/useAsync';
import type { Movie } from '../types/movie';
import './HomePage.css';

const FOR_YOU_GENRES = 3;
const FOR_YOU_FILMS = 20;

/* The movies API filters by one genre, so ask once per genre and take turns. */
async function getForYou(genres: string[]): Promise<Movie[]> {
  const lists = await Promise.all(
    genres.map(async (genre) => (await searchMovies({ query: '', genre, decade: null, minRating: null })).movies),
  );
  const films = new Map<number, Movie>(); // a film in two genres appears once
  for (let i = 0; films.size < FOR_YOU_FILMS && lists.some((list) => i < list.length); i++) {
    for (const list of lists) if (list[i]) films.set(list[i].id, list[i]);
  }
  return [...films.values()].slice(0, FOR_YOU_FILMS);
}

/*
  A page component: it gathers data (through the api/ layer) and arranges
  reusable components. It contains almost no styling or markup of its own.
*/
export function HomePage() {
  const { hasFilters: searching } = useSearchFilters();
  const trending = useAsync(getTrending, []);
  const popular = useAsync(getPopular, []);
  const topRated = useAsync(getTopRated, []);
  const recent = useAsync(getRecentlyReleased, []);
  const upcoming = useAsync(getUpcoming, []);
  const genres = usePreferences().preferences.favouriteGenres.slice(0, FOR_YOU_GENRES);
  const forYou = useAsync(() => getForYou(genres), [genres.join()]);

  useDocumentTitle(searching ? 'Search' : '');

  const rows: { title: string; state: AsyncState<Movie[]> & { reload: () => void }; variant: CardVariant }[] = [
    { title: 'Trending this week', state: trending, variant: 'backdrop' },
    { title: 'Popular', state: popular, variant: 'poster' },
    { title: 'Top rated', state: topRated, variant: 'poster' },
    { title: 'Recently released', state: recent, variant: 'poster' },
    { title: 'Upcoming', state: upcoming, variant: 'backdrop' },
  ];

  if (genres.length > 0 && !(forYou.status === 'success' && forYou.data.length === 0)) {
    rows.unshift({ title: `For you: ${genres.join(', ')}`, state: forYou, variant: 'poster' });
  }

  // When a search starts, the hero and rows step aside; jump back to the top
  // so the results are in view instead of leaving the user mid-page.
  useEffect(() => {
    if (searching) window.scrollTo({ top: 0 });
  }, [searching]);

  // A search replaces the hero and rows with results.
  if (searching) {
    return (
      <>
        <SearchResults />
        <SiteFooter />
      </>
    );
  }

  return (
    <>
      {trending.status === 'success' && <Hero movies={trending.data.slice(0, 5)} />}
      {trending.status === 'loading' && (
        <div className="home__hero-placeholder on-image on-image--top" aria-busy="true">
          <WakingNotice />
        </div>
      )}
      {trending.status === 'error' && (
        <div className="home__hero-placeholder home__hero-placeholder--error on-image on-image--top">
          <ErrorState message="Could not load the featured films." onRetry={trending.reload} />
        </div>
      )}

      <div className="home__rows">
        {rows.map((row, i) => (
          <MovieRow
            key={row.title}
            number={i + 1}
            title={row.title}
            variant={row.variant}
            loading={row.state.status === 'loading'}
            error={row.state.status === 'error' ? 'Could not load these films.' : undefined}
            onRetry={row.state.reload}
            movies={row.state.status === 'success' ? row.state.data : undefined}
          />
        ))}
      </div>

      <SiteFooter />
    </>
  );
}
