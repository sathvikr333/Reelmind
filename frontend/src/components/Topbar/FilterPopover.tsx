import { useCallback, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { getGenres } from '../../api/movies';
import { useAsync } from '../../hooks/useAsync';
import { useDismiss } from '../../hooks/useDismiss';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { FilterChip } from '../FilterChip/FilterChip';
import { Icon } from '../Icon';

const DECADES = [2020, 2010, 2000, 1990, 1980, 1970];
const RATINGS = [7.5, 8, 8.5];

/*
  The "Filters" button and the glass panel that drops down from it.
  The chips don't keep their own state: they read the URL (useSearchFilters)
  and change it (useSearchActions). Only "is the panel open" is local.
*/
export function FilterPopover() {
  const { genre, decade, minRating } = useSearchFilters();
  const { toggle, clearAll } = useSearchActions();
  const genres = useAsync(getGenres, []);

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  const activeCount = [genre !== '', decade !== null, minRating !== null].filter(Boolean).length;

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button
        type="button"
        className="topbar__icon-btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={activeCount ? `Filters, ${activeCount} active` : 'Filters'}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="sliders" />
        {activeCount > 0 && <span className="topbar__badge">{activeCount}</span>}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="popover popover--filters"
            role="dialog"
            aria-label="Filters"
            initial={{ opacity: 0, y: -10, scale: 0.97, rotateX: -6 }}
            animate={{ opacity: 1, y: 0, scale: 1, rotateX: 0 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          >
            <fieldset className="popover__group">
              <legend>Genre</legend>
              {genres.status === 'success' &&
                genres.data.map((name) => (
                  <FilterChip key={name} label={name} active={genre === name} onToggle={() => toggle('genre', name, genre === name)} />
                ))}
            </fieldset>

            <fieldset className="popover__group">
              <legend>Decade</legend>
              {DECADES.map((start) => (
                <FilterChip
                  key={start}
                  label={`${start}s`}
                  active={decade === start}
                  onToggle={() => toggle('decade', start, decade === start)}
                />
              ))}
            </fieldset>

            <fieldset className="popover__group">
              <legend>Rating</legend>
              {RATINGS.map((value) => (
                <FilterChip
                  key={value}
                  label={`${value}+`}
                  active={minRating === value}
                  onToggle={() => toggle('rating', value, minRating === value)}
                />
              ))}
            </fieldset>

            {activeCount > 0 && (
              <button type="button" className="btn btn--link" onClick={clearAll}>
                Reset filters
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
