import { useState, type FocusEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotionConfig,
  useScroll,
  useSpring,
  useTransform,
  type Variants,
} from 'motion/react';
import type { Movie } from '../../types/movie';
import { backdropSrcSet, backdropUrl, posterUrl } from '../../api/images';
import { formatRating, formatRuntime, pad2, releaseYear } from '../../utils/format';
import { useWatchlist } from '../../context/watchlistContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Icon } from '../Icon';
import { TrailerDialog } from '../TrailerModal/TrailerDialog';
import './Hero.css';

const EASE = [0.16, 1, 0.3, 1] as const;

// Variants: named animation states. The parent switches between "hidden" and
// "show", and every child with matching variants follows, one after another.
const copyVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.15 } },
  exit: { opacity: 0, y: -16, transition: { duration: 0.3 } },
};
const riseIn: Variants = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.8, ease: EASE } },
};
const wordIn: Variants = {
  hidden: { y: '105%' },
  show: { y: '0%', transition: { duration: 0.9, ease: EASE } },
};

interface HeroProps {
  movies: Movie[];
}

/*
  The homepage's featured-film banner. Built in depth layers:
    1. backdrop image   - drifts opposite the mouse, and slower than the page on scroll
    2. shading          - keeps the text readable
    3. copy             - title, logline, actions
    4. floating poster  - tilts in 3D toward the mouse
    5. reel             - film frames to pick a film, with a progress bar
  Layers moving by different amounts is what creates the 2.5D feeling.
*/
export function Hero({ movies }: HeroProps) {
  const [index, setIndex] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [focused, setFocused] = useState(false); // keyboard focus is inside
  const [stopped, setStopped] = useState(false); // the pause button
  const [trailerMovie, setTrailerMovie] = useState<Movie | null>(null);
  const reduceMotion = useReducedMotionConfig();
  const { has, toggle } = useWatchlist();
  // No room for the poster there (Hero.css): don't download it either.
  const isPhone = useMediaQuery('(max-width: 820px)');

  // Pointer position over the hero, from -0.5 to 0.5 on each axis.
  // Motion values update the DOM directly, without re-rendering React.
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const smoothX = useSpring(pointerX, { stiffness: 50, damping: 16 });
  const smoothY = useSpring(pointerY, { stiffness: 50, damping: 16 });
  const { scrollY } = useScroll();

  const backdropX = useTransform(smoothX, (v) => v * -36);
  const backdropY = useTransform([smoothY, scrollY], ([p, s]: number[]) => p * -22 + s * 0.35);
  const backdropScale = useTransform(scrollY, [0, 800], [1.08, 1.2]);
  const copyX = useTransform(smoothX, (v) => v * 14);
  const posterRotateY = useTransform(smoothX, (v) => v * 26);
  const posterRotateX = useTransform(smoothY, (v) => v * -18);
  const posterX = useTransform(smoothX, (v) => v * 30);
  const lightX = useTransform(smoothX, (v) => v * 140);
  const lightY = useTransform(smoothY, (v) => v * 90);
  const contentY = useTransform(scrollY, [0, 700], [0, -140]);
  const contentOpacity = useTransform(scrollY, [0, 520], [1, 0]);

  const movie = movies[index];
  if (!movie) return null;

  const inWatchlist = has(movie.id);
  const paused = hovering || focused || stopped || trailerMovie !== null;
  const rotating = !reduceMotion && movies.length > 1;
  const next = () => setIndex((i) => (i + 1) % movies.length);

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    if (reduceMotion || event.pointerType !== 'mouse') return;
    const box = event.currentTarget.getBoundingClientRect();
    pointerX.set((event.clientX - box.left) / box.width - 0.5);
    pointerY.set((event.clientY - box.top) / box.height - 0.5);
  }

  function handlePointerLeave() {
    pointerX.set(0);
    pointerY.set(0);
    setHovering(false);
  }

  // Someone tabbing through the slide mustn't have it change under them. A
  // mouse click also focuses, but that is covered by hovering.
  function handleFocus(event: FocusEvent<HTMLElement>) {
    if (event.target.matches(':focus-visible')) setFocused(true);
  }

  function handleBlur(event: FocusEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }

  return (
    <section
      className="hero on-image on-image--top"
      aria-roledescription="carousel"
      aria-label="Featured films"
      onPointerMove={handlePointerMove}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <motion.div className="hero__backdrop" style={{ x: backdropX, y: backdropY, scale: backdropScale }}>
        <AnimatePresence initial={false}>
          <motion.img
            key={movie.id}
            src={backdropUrl(movie.backdropPath, 'w1280')}
            srcSet={backdropSrcSet(movie.backdropPath)}
            sizes="100vw"
            alt=""
            fetchPriority="high"
            decoding="async"
            initial={{ opacity: 0, scale: 1.08 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.6, ease: EASE }}
          />
        </AnimatePresence>
      </motion.div>
      <div className="hero__shade" />
      {/* A red light that drifts with the pointer, between the backdrop and the copy. */}
      <motion.div className="hero__light" style={{ x: lightX, y: lightY }} aria-hidden="true" />

      <motion.div className="hero__inner" style={{ y: contentY, opacity: contentOpacity }}>
        <motion.div className="hero__copy" style={{ x: copyX }}>
          <AnimatePresence mode="wait">
            <motion.div key={movie.id} variants={copyVariants} initial="hidden" animate="show" exit="exit">
              <motion.p className="hero__eyebrow" variants={riseIn}>
                <span className="hero__live" aria-hidden="true" />
                Trending this week
                <span className="hero__eyebrow-num">No. {pad2(index + 1)}</span>
              </motion.p>

              <h1 className="hero__title" aria-label={movie.title}>
                {movie.title.split(' ').map((word, i) => (
                  <span className="hero__word" key={`${word}-${i}`} aria-hidden="true">
                    <motion.span variants={wordIn}>{word}</motion.span>
                  </span>
                ))}
              </h1>

              <motion.p className="hero__logline" variants={riseIn}>
                {movie.logline}
              </motion.p>

              <motion.ul className="hero__meta" variants={riseIn}>
                <li className="hero__rating">
                  <Icon name="star" /> {formatRating(movie.tmdbRating)} <small>TMDB</small>
                </li>
                {releaseYear(movie) && <li>{releaseYear(movie)}</li>}
                {movie.runtimeMinutes !== null && <li>{formatRuntime(movie.runtimeMinutes)}</li>}
                {movie.genres.length > 0 && <li>{movie.genres.join(' / ')}</li>}
              </motion.ul>

              <motion.div className="hero__actions" variants={riseIn}>
                {movie.trailerKey && (
                  <button type="button" className="btn btn--primary" onClick={() => setTrailerMovie(movie)}>
                    <Icon name="play" /> Play trailer
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--ghost"
                  aria-pressed={inWatchlist}
                  onClick={() => toggle(movie)}
                >
                  <Icon name={inWatchlist ? 'check' : 'plus'} />
                  {inWatchlist ? 'In watchlist' : 'Watchlist'}
                </button>
                <Link className="btn btn--link" to={`/movie/${movie.id}`}>
                  Details <Icon name="arrow-right" />
                </Link>
              </motion.div>
            </motion.div>
          </AnimatePresence>
        </motion.div>

        {!isPhone && (
          <div className="hero__stage" aria-hidden="true">
            <motion.div
              className="hero__poster-tilt"
              style={{ rotateY: posterRotateY, rotateX: posterRotateX, x: posterX }}
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={movie.id}
                  className="hero__poster"
                  initial={{ opacity: 0, rotateY: -50, z: -260, y: 40 }}
                  animate={{ opacity: 1, rotateY: 0, z: 0, y: 0 }}
                  exit={{ opacity: 0, rotateY: 40, z: -200, transition: { duration: 0.35 } }}
                  transition={{ duration: 1.1, ease: EASE, delay: 0.1 }}
                >
                  <span className="hero__poster-glow" />
                  <img src={posterUrl(movie.posterPath, 'w500')} alt="" width={500} height={750} decoding="async" />
                  <span className="hero__poster-sheen" />
                  <span className="hero__poster-frame" />
                </motion.div>
              </AnimatePresence>
            </motion.div>
          </div>
        )}
      </motion.div>

      <div className="hero__reel" role="tablist" aria-label="Choose a featured film">
        {movies.map((m, i) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={i === index}
            aria-label={m.title}
            className={`hero__frame${i === index ? ' is-active' : ''}`}
            onClick={() => setIndex(i)}
          >
            <img src={backdropUrl(m.backdropPath, 'w300')} alt="" loading="lazy" />
            <span className="hero__frame-num">{pad2(i + 1)}</span>
            {/* The bar's CSS animation lasts one slide; when it ends we move on.
                Pausing the animation (hover, trailer open) pauses the slideshow. */}
            {i === index && rotating && (
              <span
                className={`hero__progress${paused ? ' is-paused' : ''}`}
                onAnimationEnd={next}
                aria-hidden="true"
              />
            )}
          </button>
        ))}
        {rotating && (
          <button
            type="button"
            className="hero__pause"
            aria-label={stopped ? 'Play slideshow' : 'Pause slideshow'}
            onClick={() => {
              setStopped((s) => !s);
              setFocused(false); // pressing Play means play, even while focused
            }}
          >
            <Icon name={stopped ? 'play' : 'pause'} />
          </button>
        )}
        <p className="hero__counter" aria-hidden="true">
          <span>{pad2(index + 1)}</span> / {pad2(movies.length)}
        </p>
      </div>

      <TrailerDialog movie={trailerMovie} onClose={() => setTrailerMovie(null)} />
    </section>
  );
}
