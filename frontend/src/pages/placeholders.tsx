import { Link, useParams } from 'react-router-dom';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { getMovie } from '../api/movies';
import { useAsync } from '../hooks/useAsync';

/* Pages that later stages will build out. Each one already has its route. */

export function DiscoverPage() {
  return (
    <ComingSoon eyebrow="Stage 3" title="Discover">
      <p>Search, plus genre, year and rating filters, arrive in the next stage.</p>
    </ComingSoon>
  );
}

export function ProfilePage() {
  return (
    <ComingSoon eyebrow="Stage 5" title="Profile">
      <p>Your diary, ratings and viewing stats will live here once accounts exist.</p>
    </ComingSoon>
  );
}

export function MovieDetailsPage() {
  // useParams reads the ":id" part of the URL /movie/:id.
  const { id } = useParams();
  const movie = useAsync(() => getMovie(Number(id)), [id]);
  const title = movie.status === 'success' && movie.data ? movie.data.title : 'Film';

  return (
    <ComingSoon eyebrow="Stage 4 · Film page" title={title}>
      <p>
        Backdrop, cast, director, reviews and the trailer come in stage 4. <Link to="/">Back to home</Link>
      </p>
    </ComingSoon>
  );
}

export function NotFoundPage() {
  return (
    <ComingSoon eyebrow="404" title="Lost reel">
      <p>
        This page isn’t in our archive. <Link to="/">Back to home</Link>
      </p>
    </ComingSoon>
  );
}
