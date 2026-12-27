import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion, useReducedMotionConfig, useScroll, useTransform } from 'motion/react';
import { backdropUrl, posterUrl } from '../api/images';
import { getMovie, getSimilarMovies } from '../api/movies';
import { Cast } from '../components/Cast/Cast';
import { ComingSoon } from '../components/ComingSoon/ComingSoon';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { Icon } from '../components/Icon';
import { LogWatchModal } from '../components/LogWatch/LogWatchModal';
import { MovieRow } from '../components/MovieRow/MovieRow';
import { PosterFallback } from '../components/PosterFallback/PosterFallback';
import { ReactionButtons } from '../components/Reviews/ReactionButtons';
import { Reviews } from '../components/Reviews/Reviews';
import { ShareWithGroup } from '../components/ShareWithGroup/ShareWithGroup';
import { SiteFooter } from '../components/SiteFooter/SiteFooter';
import { Tilt } from '../components/Tilt/Tilt';
import { TrailerModal } from '../components/TrailerModal/TrailerModal';
import { WhereToWatch } from '../components/WhereToWatch/WhereToWatch';
import { useWatchlist } from '../context/watchlistContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFilmActivity } from '../hooks/useFilmActivity';
import type { Movie } from '../types/movie';
import { formatRating, formatRuntime, releaseYear } from '../utils/format';
import './MovieDetailsPage.css';

const EASE = [0.16, 1, 0.3, 1] as const;
// Release and watch dates have no time of day: read them as UTC, or they show
// as the day before for anyone west of Greenwich.
const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function MovieDetailsPage() {
  // useParams reads the ":id" part of the URL /movie/:id.
  const { id } = useParams();
  const movieId = Number(id);
  const movie = useAsync(() => getMovie(movieId), [movieId]);
  const similar = useAsync(() => getSimilarMovies(movieId), [movieId]);

  useDocumentTitle(movie.status === 'success' ? (movie.data?.title ?? 'Not found') : null);

  if (movie.status === 'loading') {
    return (
      <section className="details details--loading" aria-busy="true">
        <div className="details__skeleton" />
        <WakingNotice />
      </section>
    );
  }

  if (movie.status === 'error') {
    return (
      <section className="page">
        <ErrorState message="Could not load this film." onRetry={movie.reload} />
      </section>
    );
  }

  if (!movie.data) {
    return (
      <ComingSoon eyebrow="404" title="No such film">
        <p>
          That film isn’t in our archive. <Link to="/">Back to home</Link>
        </p>
      </ComingSoon>
    );
  }

  return (
    <FilmPage
      film={movie.data}
      similar={similar.status === 'success' ? similar.data : []}
      onRetrySimilar={similar.status === 'error' ? similar.reload : undefined}
    />
  );
}

interface FilmPageProps {
  film: Movie;
  similar: Movie[];
  /** Set when "More like this" failed to load. */
  onRetrySimilar?: () => void;
}

function FilmPage({ film, similar, onRetrySimilar }: FilmPageProps) {
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [justLogged, setJustLogged] = useState(false);
  const { has, toggle } = useWatchlist();
  const reduceMotion = useReducedMotionConfig();
  // The backdrop moves slower than the page, which makes it feel far away.
  const { scrollY } = useScroll();
  const backdropY = useTransform(scrollY, [0, 700], [0, reduceMotion ? 0 : 140]);
  const activity = useFilmActivity(film);
  const saved = has(film.id);
  const community = activity.stats;

  // Reviews sit below the overview, so the hero links down to them: scroll
  // there and put the cursor in the review box (or on the section itself
  // for a guest, whose first stop is the "Sign in" button).
  function goToReviews(event?: { preventDefault: () => void }) {
    event?.preventDefault();
    const section = document.getElementById('reviews');
    if (!section) return;
    section.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    const target = document.getElementById('review-body') ?? section;
    target.focus({ preventScroll: true });
  }

  return (
    <>
      <article className="details">
        <motion.div className="details__backdrop" style={{ y: backdropY }}>
          <motion.img
            key={film.id}
            src={backdropUrl(film.backdropPath, 'w1280')}
            srcSet={
              film.backdropPath
                ? `${backdropUrl(film.backdropPath, 'w780')} 780w, ${backdropUrl(film.backdropPath, 'w1280')} 1280w`
                : undefined
            }
            sizes="100vw"
            alt=""
            initial={{ opacity: 0, scale: 1.1 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 1.6, ease: EASE }}
          />
        </motion.div>
        <div className="details__shade" />
        <div className="details__light" aria-hidden="true" />

        <div className="details__top">
          <Link to="/" className="details__back">
            <Icon name="chevron-left" /> Back
          </Link>

          <div className="details__main">
            <Tilt className="details__poster-wrap" degrees={10}>
              <motion.div
                className="details__poster"
                initial={{ opacity: 0, y: 40, rotateY: -18 }}
                animate={{ opacity: 1, y: 0, rotateY: 0 }}
                transition={{ duration: 1, ease: EASE, delay: 0.1 }}
              >
                <span className="details__poster-glow" aria-hidden="true" />
                {film.posterPath ? (
                  <img src={posterUrl(film.posterPath, 'w500')} alt={`${film.title} poster`} />
                ) : (
                  <PosterFallback title={film.title} year={releaseYear(film)} />
                )}
              </motion.div>
            </Tilt>

            <motion.div
              className="details__info"
              initial="hidden"
              animate="show"
              variants={{ hidden: {}, show: { transition: { staggerChildren: 0.07, delayChildren: 0.2 } } }}
            >
              <motion.p className="details__genres" variants={rise}>
                {film.genres.map((g) => (
                  <span key={g}>{g}</span>
                ))}
              </motion.p>
              <motion.h1 className="details__title" variants={rise}>
                {film.title}
              </motion.h1>
              <motion.p className="details__logline" variants={rise}>
                {film.logline}
              </motion.p>

              <motion.ul className="details__meta" variants={rise}>
                <li className="details__rating">
                  <Icon name="star" />
                  {formatRating(film.tmdbRating)} <small>TMDB</small>
                </li>
                {community.ratingCount > 0 && (
                  <li className="details__rating details__rating--rm">
                    <Icon name="star" />
                    {formatRating(community.ratingAvg)} <small>ReelMind · {community.ratingCount.toLocaleString('en')}</small>
                  </li>
                )}
                <li>
                  <a href="#reviews" className="details__reviews-link" onClick={goToReviews}>
                    {community.reviewCount === 0
                      ? 'Be the first to review'
                      : `${community.reviewCount.toLocaleString('en')} ${community.reviewCount === 1 ? 'review' : 'reviews'}`}
                  </a>
                </li>
                {releaseYear(film) && <li>{releaseYear(film)}</li>}
                {film.runtimeMinutes !== null && <li>{formatRuntime(film.runtimeMinutes)}</li>}
              </motion.ul>

              <motion.div className="details__actions" variants={rise}>
                {/* A film icon, not "play": ReelMind shows where to watch, it doesn't stream. */}
                <button type="button" className="btn btn--primary" aria-haspopup="dialog" onClick={() => setWatchOpen(true)}>
                  <Icon name="film" /> Watch movie
                </button>
                {film.trailerKey && (
                  <button type="button" className="btn btn--ghost" onClick={() => setTrailerOpen(true)}>
                    <Icon name="play" /> Watch trailer
                  </button>
                )}
                <button type="button" className="btn btn--ghost" aria-pressed={saved} onClick={() => toggle(film)}>
                  <Icon name={saved ? 'check' : 'plus'} /> {saved ? 'On your watchlist' : 'Add to watchlist'}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => (activity.signedIn ? setLogOpen(true) : activity.askToSignIn())}
                >
                  <Icon name="calendar" /> Log a watch
                </button>
                <button type="button" className="btn btn--ghost" onClick={goToReviews}>
                  <Icon name="star" /> {activity.mine?.review ? 'Your review' : 'Rate & review'}
                </button>
                {activity.signedIn && <ShareWithGroup key={film.id} movieId={film.id} movieTitle={film.title} />}
                <ReactionButtons activity={activity} />
              </motion.div>
              {activity.mine && activity.mine.timesWatched > 0 && (
                <motion.p className="watched-note" variants={rise} role={justLogged ? 'status' : undefined}>
                  <Icon name="check" />
                  {justLogged ? 'Logged. ' : ''}
                  Watched {activity.mine.timesWatched === 1 ? 'once' : `${activity.mine.timesWatched} times`}
                  {activity.mine.lastWatchedOn && ` · last on ${dateFormat.format(new Date(activity.mine.lastWatchedOn))}`}
                </motion.p>
              )}
            </motion.div>
          </div>
        </div>
      </article>

      <div className="details__body">
        <div className="details__columns">
          <section className="details__overview" aria-labelledby="overview-title">
            <h2 id="overview-title" className="details__h2">
              Overview
            </h2>
            <p>{film.overview || 'No overview yet.'}</p>
          </section>

          <aside className="facts" aria-label="Film details">
            <dl>
              <div>
                <dt>Director</dt>
                <dd>{film.director ?? 'Unknown'}</dd>
              </div>
              <div>
                <dt>Released</dt>
                <dd>{film.releaseDate ? dateFormat.format(new Date(film.releaseDate)) : 'Unknown'}</dd>
              </div>
              <div>
                <dt>Runtime</dt>
                <dd>{formatRuntime(film.runtimeMinutes) ?? 'Unknown'}</dd>
              </div>
              <div>
                <dt>Genres</dt>
                <dd>{film.genres.join(', ')}</dd>
              </div>
              <div>
                <dt>Rating</dt>
                <dd>{film.tmdbRating === null ? 'No votes yet' : `${formatRating(film.tmdbRating)} / 10 on TMDB`}</dd>
              </div>
            </dl>
          </aside>
        </div>

        <Cast film={film} />

        {/* key: a new film gets a fresh form instead of reusing the last film's text. */}
        <Reviews key={film.id} movieId={film.id} movieTitle={film.title} activity={activity} />
      </div>

      {similar.length > 0 && (
        <MovieRow number={1} title="More like this" variant="poster" movies={similar} />
      )}

      {onRetrySimilar && (
        <MovieRow number={1} title="More like this" error="Could not load similar films." onRetry={onRetrySimilar} />
      )}

      <SiteFooter />

      <TrailerModal movie={trailerOpen ? film : null} onClose={() => setTrailerOpen(false)} />
      <WhereToWatch
        key={film.id}
        movieId={film.id}
        title={film.title}
        open={watchOpen}
        onClose={() => setWatchOpen(false)}
      />
      {logOpen && (
        <LogWatchModal
          open
          onClose={() => setLogOpen(false)}
          onLogged={() => setJustLogged(true)}
          filmTitle={film.title}
          activity={activity}
        />
      )}
    </>
  );
}

const rise = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.8, ease: EASE } },
};
