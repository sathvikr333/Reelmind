import { useDragScroll } from '../../hooks/useDragScroll';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotionConfig } from 'motion/react';
import type { Movie } from '../../types/movie';
import { pad2 } from '../../utils/format';
import { ErrorState } from '../ErrorState/ErrorState';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { Icon } from '../Icon';
import { MovieCard, type CardVariant } from '../MovieCard/MovieCard';
import './MovieRow.css';

interface MovieRowProps {
  number: number;
  title: string;
  movies?: Movie[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  variant?: CardVariant;
  seeAllTo?: string;
}

const SKELETON_COUNT = 7;

/*
  A titled, horizontally scrolling shelf of cards.
  Cards near the left and right edges turn away in 3D, like a carousel
  drum. JS measures where each card is and writes a CSS variable (--edge,
  from -1 to 1); CSS turns that number into a rotation.
*/
export function MovieRow({ number, title, movies, loading = false, error, onRetry, variant = 'poster', seeAllTo }: MovieRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  useDragScroll(scrollerRef);
  const reduceMotion = useReducedMotionConfig();
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    setAtStart(scroller.scrollLeft < 8);
    setAtEnd(scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 8);

    if (reduceMotion) return;
    const box = scroller.getBoundingClientRect();
    for (const item of scroller.querySelectorAll<HTMLElement>('.row__item')) {
      const r = item.getBoundingClientRect();
      // Position of the card's centre: -1 = left edge, 0 = middle, 1 = right edge.
      const position = ((r.left + r.width / 2 - box.left) / box.width) * 2 - 1;
      // Only the outer 30% on each side bends.
      const bend = Math.sign(position) * Math.max(0, Math.abs(position) - 0.7) / 0.3;
      const edge = Math.max(-1, Math.min(1, bend));
      item.style.setProperty('--edge', edge.toFixed(3));
      item.style.setProperty('--edge-abs', Math.abs(edge).toFixed(3));
    }
  }, [reduceMotion]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    // requestAnimationFrame: measure at most once per screen refresh.
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    schedule();
    scroller.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [measure, movies]);

  function scrollByPage(direction: 1 | -1) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollBy({ left: direction * scroller.clientWidth * 0.8, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  return (
    <motion.section
      className={`row row--${variant}`}
      aria-labelledby={`row-${number}`}
      initial={{ opacity: 0, y: 48 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-60px' }}
      transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
    >
      <header className="row__head">
        <span className="row__num">{pad2(number)}</span>
        <h2 className="row__title" id={`row-${number}`}>
          {title}
        </h2>
        <span className="row__rule" aria-hidden="true" />
        {seeAllTo && (
          <Link className="row__all" to={seeAllTo}>
            See all <Icon name="arrow-right" />
          </Link>
        )}
      </header>

      <div className="row__viewport">
        <button
          type="button"
          className="row__arrow row__arrow--prev"
          onClick={() => scrollByPage(-1)}
          disabled={atStart}
          aria-label={`Scroll ${title} left`}
        >
          <Icon name="chevron-left" />
        </button>

        <div className="row__scroller" ref={scrollerRef}>
          {error &&
            (onRetry ? <ErrorState message={error} onRetry={onRetry} /> : <p className="row__message">{error}</p>)}

          {!error && loading &&
            Array.from({ length: SKELETON_COUNT }, (_, i) => (
              <div key={i} className={`row__item row__skeleton row__skeleton--${variant}`} aria-hidden="true" />
            ))}

          {!error && !loading && movies?.length === 0 && <p className="row__message">No films here right now.</p>}

          {!error && !loading && movies?.map((movie) => (
            <div className="row__item" key={movie.id}>
              <MovieCard movie={movie} variant={variant} />
            </div>
          ))}
        </div>

        <button
          type="button"
          className="row__arrow row__arrow--next"
          onClick={() => scrollByPage(1)}
          disabled={atEnd}
          aria-label={`Scroll ${title} right`}
        >
          <Icon name="chevron-right" />
        </button>
      </div>
      {loading && <WakingNotice />}
    </motion.section>
  );
}
