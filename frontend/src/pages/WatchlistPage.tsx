import { Link } from 'react-router-dom';
import { getMoviesByIds } from '../api/movies';
import { useWatchlist } from '../context/watchlistContext';
import { useAsync } from '../hooks/useAsync';
import { MovieCard } from '../components/MovieCard/MovieCard';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import './WatchlistPage.css';

export function WatchlistPage() {
  const { ids } = useWatchlist();
  // Re-fetch whenever the saved ids change (e.g. a card is removed here).
  const saved = useAsync(() => getMoviesByIds(ids), [ids.join(',')]);

  if (ids.length === 0) {
    return (
      <ComingSoon eyebrow="Your watchlist" title="Empty reel">
        <p>
          Nothing saved yet. Press <strong>+</strong> on any film to keep it here. Start on the{' '}
          <Link to="/">home page</Link>.
        </p>
      </ComingSoon>
    );
  }

  return (
    <section className="watchlist">
      <header className="watchlist__head">
        <p className="watchlist__eyebrow">Your watchlist</p>
        <h1 className="watchlist__title">
          {ids.length} {ids.length === 1 ? 'film' : 'films'} to watch
        </h1>
      </header>

      {saved.status === 'success' && (
        <div className="watchlist__grid">
          {saved.data.map((movie) => (
            <MovieCard key={movie.id} movie={movie} />
          ))}
        </div>
      )}
      {saved.status === 'loading' && <p className="watchlist__note">Loading your films…</p>}
      {saved.status === 'error' && <p className="watchlist__note">Could not load your watchlist.</p>}
    </section>
  );
}
