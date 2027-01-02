import type { ReactNode } from 'react';
import { WakingNotice } from '../ErrorState/WakingNotice';
import '../MovieCard/MovieCard.css';
import '../PersonRow/PersonRow.css';
import './Skeleton.css';

/*
  A loading state shaped like what is coming, so nothing jumps when it
  arrives. Screen readers get one sentence; the shapes are only decoration.
*/
export function Loading({ what, children }: { what: string; children: ReactNode }) {
  return (
    <>
      <p className="visually-hidden" role="status">
        Loading {what}…
      </p>
      <div aria-hidden="true">{children}</div>
      <WakingNotice />
    </>
  );
}

/** One line of text, in whatever type size it is put in. `phone`: only there,
    where the same text wraps to more lines. */
export function Line({ width = '100%', phone = false }: { width?: number | string; phone?: boolean }) {
  return (
    <span className={`film-grid__skeleton skeleton-line${phone ? ' skeleton-line--phone' : ''}`} style={{ width }}>
      {'\u00a0'}
    </span>
  );
}

/** A picture, button or input. */
export function Box({ width, height, round }: { width: number | string; height: number; round?: boolean }) {
  return (
    <span className="film-grid__skeleton skeleton-box" style={{ width, height, borderRadius: round ? '50%' : undefined }} />
  );
}

/** A few sentences someone wrote. */
export function Paragraph() {
  return (
    <>
      <Line />
      <Line phone />
      <Line phone />
      <Line phone />
      <Line width="70%" />
    </>
  );
}

/** One poster card, for inside a .film-grid. */
export function FilmSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="film-grid__skeleton" />
      <div className="card__caption">
        <div className="card__title">
          <Line width="80%" />
        </div>
        <div className="card__meta">
          <Line width="50%" />
        </div>
      </div>
    </div>
  );
}

export function FilmGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="film-grid">
      {Array.from({ length: count }, (_, i) => (
        <FilmSkeleton key={i} />
      ))}
    </div>
  );
}

/** Rows of members (PersonRow); `actions`: with a button. */
export function PeopleSkeleton({ count = 3, actions = false }: { count?: number; actions?: boolean }) {
  return Array.from({ length: count }, (_, i) => (
    <div key={i} className="person">
      <div className="person__link">
        <Box width={44} height={44} round />
        <span className="person__text skeleton-fill">
          <strong>
            <Line width={140} />
          </strong>
          <small>
            <Line width={90} />
          </small>
        </span>
      </div>
      {actions && (
        <div className="person__actions">
          <Box width={120} height={40} />
        </div>
      )}
    </div>
  ));
}
