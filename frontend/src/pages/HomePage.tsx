import { useEffect } from 'react';
import { Hero } from '../components/Hero/Hero';
import { MovieRow } from '../components/MovieRow/MovieRow';
import type { CardVariant } from '../components/MovieCard/MovieCard';
import { SearchResults } from '../components/SearchResults/SearchResults';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { getPopular, getRecentlyReleased, getTopRated, getTrending, getUpcoming } from '../api/movies';
import { useSearchFilters } from '../hooks/useSearchFilters';
import { useAsync, type AsyncState } from '../hooks/useAsync';
import type { Movie } from '../types/movie';
import './HomePage.css';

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

  const rows: { title: string; state: AsyncState<Movie[]>; variant: CardVariant }[] = [
    { title: 'Trending this week', state: trending, variant: 'backdrop' },
    { title: 'Popular', state: popular, variant: 'poster' },
    { title: 'Top rated', state: topRated, variant: 'poster' },
    { title: 'Recently released', state: recent, variant: 'poster' },
    { title: 'Upcoming', state: upcoming, variant: 'backdrop' },
  ];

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
      {trending.status === 'success' ? (
        <Hero movies={trending.data.slice(0, 5)} />
      ) : (
        <div className="home__hero-placeholder" aria-busy="true" />
      )}

      <div className="home__rows">
        {rows.map((row, i) => (
          <MovieRow
            key={row.title}
            number={i + 1}
            title={row.title}
            variant={row.variant}
            loading={row.state.status === 'loading'}
            error={row.state.status === 'error' ? 'Could not load these films. Try again later.' : undefined}
            movies={row.state.status === 'success' ? row.state.data : undefined}
          />
        ))}
      </div>

      <SiteFooter />
    </>
  );
}
