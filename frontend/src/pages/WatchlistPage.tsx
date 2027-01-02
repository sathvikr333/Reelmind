import { Link } from 'react-router-dom';
import { useWatchlist } from '../context/watchlistContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFilmsByIds } from '../hooks/useFilmsByIds';
import { MovieCard } from '../components/MovieCard/MovieCard';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { FilmGridSkeleton, FilmSkeleton, Loading } from '../components/Skeleton/Skeleton';

const NONE: number[] = [];
const films = (n: number) => `${n} ${n === 1 ? 'film' : 'films'}`;

export function WatchlistPage() {
  const { ids, movies, status, pending, retry } = useWatchlist();
  useDocumentTitle('Watchlist');
  // Guests only have ids, so their films are fetched here; a signed-in list
  // already arrived whole.
  const guest = movies === null && status === 'ready';
  const fetched = useFilmsByIds(guest ? ids : NONE);

  if (status === 'ready' && ids.length === 0 && pending === 0) {
    return (
      <ComingSoon eyebrow="Your watchlist" title="Empty reel">
        <p>
          Nothing saved yet. Press <strong>+</strong> on any film to keep it here. Start on the{' '}
          <Link to="/">home page</Link>.
        </p>
      </ComingSoon>
    );
  }

  const shown = movies?.map((movie) => ({ id: movie.id, movie })) ?? fetched.films;
  const fetching = shown.some((film) => film.movie === null);

  return (
    <section className="page watchlist">
      <PageHeader eyebrow="Your watchlist" title={ids.length ? `${films(ids.length)} to watch` : 'Your films'} />

      {status === 'error' && <ErrorState message="Could not load your watchlist." onRetry={retry} />}
      {status === 'ready' && pending > 0 && (
        <ErrorState message={`${films(pending)} not saved to your account yet.`} onRetry={retry} />
      )}
      {fetched.failed > 0 && <ErrorState message="Some films could not be loaded." onRetry={fetched.retry} />}

      {shown.length > 0 && (
        <div className="film-grid">
          {shown.map(({ id, movie }) => (movie ? <MovieCard key={id} movie={movie} /> : <FilmSkeleton key={id} />))}
        </div>
      )}
      {fetching && (
        <>
          <p className="visually-hidden" role="status">
            Loading your films…
          </p>
          <WakingNotice />
        </>
      )}
      {status === 'loading' && shown.length === 0 && (
        <Loading what="your films">
          <FilmGridSkeleton />
        </Loading>
      )}
    </section>
  );
}
