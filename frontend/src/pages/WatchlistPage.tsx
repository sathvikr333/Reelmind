import { Link } from 'react-router-dom';
import { getMoviesByIds } from '../api/movies';
import { useWatchlist } from '../context/watchlistContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { MovieCard } from '../components/MovieCard/MovieCard';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import './WatchlistPage.css';

const films = (n: number) => `${n} ${n === 1 ? 'film' : 'films'}`;

export function WatchlistPage() {
  const { ids, movies, status, pending, retry } = useWatchlist();
  useDocumentTitle('Watchlist');
  // Guests only have ids, so their films are fetched here; a signed-in list
  // already arrived whole. Re-fetches when the ids change.
  const guest = movies === null && status === 'ready';
  const fetched = useAsync(
    () => (guest ? getMoviesByIds(ids) : Promise.resolve({ movies: [], failed: 0 })),
    [guest, ids.join(',')],
  );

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

  const shown = movies ?? (fetched.status === 'success' ? fetched.data.movies : []);
  const loading = status === 'loading' || (guest && fetched.status === 'loading');
  const someFailed = guest && fetched.status === 'success' && fetched.data.failed > 0;

  return (
    <section className="page watchlist">
      <PageHeader eyebrow="Your watchlist" title={ids.length ? `${films(ids.length)} to watch` : 'Your films'} />

      {status === 'error' && <ErrorState message="Could not load your watchlist." onRetry={retry} />}
      {status === 'ready' && pending > 0 && (
        <ErrorState message={`${films(pending)} not saved to your account yet.`} onRetry={retry} />
      )}
      {someFailed && <ErrorState message="Some films could not be loaded." onRetry={fetched.reload} />}

      {shown.length > 0 && (
        <div className="watchlist__grid">
          {shown.map((movie) => (
            <MovieCard key={movie.id} movie={movie} />
          ))}
        </div>
      )}
      {loading && shown.length === 0 && (
        <>
          <p className="watchlist__note">Loading your films…</p>
          <WakingNotice />
        </>
      )}
    </section>
  );
}
