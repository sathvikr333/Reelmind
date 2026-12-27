import { useState, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { motion, useMotionTemplate, useMotionValue, useReducedMotionConfig, useSpring, useTransform } from 'motion/react';
import type { Movie } from '../../types/movie';
import { backdropUrl, posterUrl } from '../../api/images';
import { formatRating, formatRuntime, joinMeta, localToday, releaseYear } from '../../utils/format';
import { logWatch } from '../../api/users';
import { useAuth } from '../../context/authContext';
import { PosterFallback } from '../PosterFallback/PosterFallback';
import { useWatchlist } from '../../context/watchlistContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Icon } from '../Icon';
import './MovieCard.css';

export type CardVariant = 'poster' | 'backdrop';

interface MovieCardProps {
  movie: Movie;
  /** "poster" = tall 2:3 card, "backdrop" = wide 16:9 card with the title on the image. */
  variant?: CardVariant;
}

/*
  One reusable card, configured by props. The same component renders every
  poster on the site; `variant` changes its shape without duplicating code.
*/
export function MovieCard({ movie, variant = 'poster' }: MovieCardProps) {
  const reduceMotion = useReducedMotionConfig();
  // Fingers don't hover: a tap would leave the card stuck lifted, so the
  // lift/tilt only runs for a mouse.
  const canHover = useMediaQuery('(hover: hover) and (pointer: fine)');
  const { has, toggle } = useWatchlist();
  const { user, openAuth } = useAuth();
  const [loaded, setLoaded] = useState(false);
  // The blurred aura is a second copy of the artwork: load it on first use.
  const [lit, setLit] = useState(false);
  const [marking, setMarking] = useState<'idle' | 'saving' | 'done' | 'error'>('idle');
  const inWatchlist = has(movie.id);

  // The tick on a saved film means "I've watched it": log a diary entry for
  // today (that is what profiles and analytics count) and take the film off
  // the watchlist, the way Letterboxd does. Guests are asked to sign in,
  // because the diary lives on the server.
  async function markWatched() {
    if (!user) {
      openAuth('login');
      return;
    }
    setMarking('saving');
    try {
      await logWatch(movie.id, localToday());
      toggle(movie, false);
      setMarking('done');
      window.setTimeout(() => setMarking('idle'), 1800);
    } catch {
      setMarking('error');
      window.setTimeout(() => setMarking('idle'), 2500);
    }
  }

  // Pointer position over the card: 0..1 on each axis (0.5 = centre).
  const px = useMotionValue(0.5);
  const py = useMotionValue(0.5);
  const spring = { stiffness: 260, damping: 22 };
  const rotateX = useSpring(useTransform(py, [0, 1], [11, -11]), spring);
  const rotateY = useSpring(useTransform(px, [0, 1], [-13, 13]), spring);
  const glareX = useTransform(px, (v) => `${v * 100}%`);
  const glareY = useTransform(py, (v) => `${v * 100}%`);
  const glare = useMotionTemplate`radial-gradient(circle at ${glareX} ${glareY}, rgba(255,255,255,0.32), transparent 55%)`;

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== 'mouse') return;
    const box = event.currentTarget.getBoundingClientRect();
    px.set((event.clientX - box.left) / box.width);
    py.set((event.clientY - box.top) / box.height);
  }

  function handlePointerLeave() {
    px.set(0.5);
    py.set(0.5);
  }

  // A wide card for a film without a backdrop falls back to its poster
  // (cropped by object-fit) rather than an empty frame.
  const image =
    variant === 'backdrop' && movie.backdropPath
      ? backdropUrl(movie.backdropPath, 'w780')
      : posterUrl(movie.posterPath, variant === 'poster' ? 'w342' : 'w780');

  return (
    <article
      className={`card card--${variant}`}
      onPointerEnter={(event) => event.pointerType === 'mouse' && setLit(true)}
      onFocus={() => setLit(true)}
    >
      <Link to={`/movie/${movie.id}`} className="card__link">
        {/* Two layers behind the frame give the card depth: a blurred copy of
            the artwork that "casts its colours" on the page, and a soft
            contact shadow on the floor under it. Both react to hover. */}
        <span className="card__aura" style={lit && image ? { backgroundImage: `url(${image})` } : undefined} aria-hidden="true" />
        <span className="card__floor" aria-hidden="true" />
        <motion.div
          className="card__frame"
          style={{ rotateX, rotateY }}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          whileHover={reduceMotion || !canHover ? undefined : { z: 36, scale: 1.02 }}
          transition={{ type: 'spring', stiffness: 260, damping: 22 }}
        >
          <div className={`card__media${loaded || !image ? ' is-loaded' : ''}`}>
            {image ? (
              <img
                src={image}
                alt={`${movie.title} ${variant}`}
                loading="lazy"
                decoding="async"
                width={variant === 'poster' ? 342 : 780}
                height={variant === 'poster' ? 513 : 439}
                onLoad={() => setLoaded(true)}
              />
            ) : (
              <PosterFallback title={movie.title} year={releaseYear(movie)} />
            )}
          </div>

          <motion.span className="card__glare" style={{ background: glare }} aria-hidden="true" />

          <div className="card__overlay">
            {variant === 'backdrop' && <h3 className="card__overlay-title">{movie.title}</h3>}
            <p className="card__overlay-meta">
              {joinMeta([movie.genres.join(' / '), formatRuntime(movie.runtimeMinutes)])}
            </p>
            <span className="card__overlay-cta">
              View details <Icon name="arrow-right" />
            </span>
          </div>
        </motion.div>

        <div className="card__caption">
          <h3 className="card__title">{movie.title}</h3>
          <p className="card__meta">
            <span className="card__rating">
              <Icon name="star" />
              {formatRating(movie.tmdbRating)}
            </span>
            {releaseYear(movie) && <span>{releaseYear(movie)}</span>}
          </p>
        </div>
      </Link>

      {/* Outside the <Link>: a button inside a link is invalid HTML and
          would also trigger navigation when clicked. */}
      <div className="card__actions">
        {inWatchlist && marking !== 'done' ? (
          <>
            <button
              type="button"
              className="card__save card__remove"
              aria-label={`Remove ${movie.title} from watchlist`}
              title="Remove from watchlist"
              onClick={() => toggle(movie)}
              disabled={marking === 'saving'}
            >
              <Icon name="close" />
            </button>
            <button
              type="button"
              className={`card__save is-saved${marking === 'error' ? ' is-error' : ''}`}
              aria-label={`Mark ${movie.title} as watched today`}
              title={marking === 'error' ? 'Could not log it. Try again.' : 'Mark as watched'}
              onClick={markWatched}
              disabled={marking === 'saving'}
            >
              <Icon name="check" />
            </button>
          </>
        ) : marking === 'done' ? (
          <span className="card__save is-watched" role="status" aria-label={`${movie.title} logged as watched`}>
            <Icon name="eye" />
          </span>
        ) : (
          <button
            type="button"
            className="card__save"
            aria-label={`Add ${movie.title} to watchlist`}
            title="Add to watchlist"
            onClick={() => toggle(movie)}
          >
            <Icon name="plus" />
          </button>
        )}
      </div>
    </article>
  );
}
