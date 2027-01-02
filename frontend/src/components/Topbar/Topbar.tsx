import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { Filters } from '../Filters/Filters';
import { Icon } from '../Icon';
import { Logo } from '../Logo/Logo';
import { SearchBar } from '../SearchBar/SearchBar';
import './Topbar.css';

interface TopbarProps {
  /** Phones only: the button that opens the sidebar as a menu. */
  menu?: { ref: RefObject<HTMLButtonElement | null>; open: boolean; unread: number; onOpen: () => void };
}

/*
  The header: the search box and, on phones, the menu button and the brand.
  It lives in AppShell, outside the page, so it stays put while pages change
  and search works from every page.
*/
export function Topbar({ menu }: TopbarProps) {
  const { query } = useSearchFilters();
  const { setQuery } = useSearchActions();
  const isPhone = useMediaQuery('(max-width: 820px)');

  const [text, setText] = useState(query);
  const debounced = useDebouncedValue(text, 250);

  /*
    Keep the box in step with the URL when the URL changes from OUTSIDE (Back
    button, "Clear all"). React allows setting state during render for exactly
    this "adjust state when a prop changes" case. We skip it when the URL
    change is just our own typing arriving, so it never overwrites keystrokes.
  */
  const [seenQuery, setSeenQuery] = useState(query);
  if (query !== seenQuery) {
    setSeenQuery(query);
    if (query !== debounced.trim()) setText(query);
  }

  // Send the text to the URL once typing pauses, but only if it really changed
  // (so changing pages never re-triggers a search). If the URL already says
  // the same thing, the change came FROM the URL (e.g. opening a film from
  // the results drops ?q and empties the box): echoing it back would
  // navigate to "/" and bounce the user off the film page.
  const lastSent = useRef(query);
  useEffect(() => {
    const trimmed = debounced.trim();
    if (trimmed === lastSent.current) return;
    lastSent.current = trimmed;
    if (trimmed === query) return;
    setQuery(trimmed);
  }, [debounced, query, setQuery]);

  // Frosted background only once the page has scrolled under the header.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const busy = text.trim() !== debounced.trim();
  const filters = useFilterPanel(text);

  return (
    <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
      {menu && (
        <button
          ref={menu.ref}
          type="button"
          className="topbar__menu"
          aria-haspopup="dialog"
          aria-expanded={menu.open}
          aria-controls="sidebar"
          aria-label={menu.unread > 0 ? `Menu, ${menu.unread} unread notifications` : 'Menu'}
          onClick={menu.onOpen}
        >
          <Icon name="menu" />
          {menu.unread > 0 && <span className="topbar__dot" aria-hidden="true" />}
        </button>
      )}
      <Link to="/" className="topbar__brand" aria-label="ReelMind home">
        <Logo />
      </Link>

      <div className="topbar__search" {...filters.boxProps}>
        <SearchBar
          size="compact"
          value={text}
          onChange={setText}
          busy={busy}
          placeholder={isPhone ? 'Search films' : 'Search films, directors, actors'}
        />
        <AnimatePresence>
          {filters.open && (
            <motion.div
              className="popover popover--filters"
              role="group"
              aria-label="Browse by genre, decade or rating"
              initial={{ opacity: 0, y: -8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.99 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            >
              <Filters onReset={filters.focusBox} />
              {/* The panel covers most of a phone, and a finger has no Escape. */}
              {isPhone && (
                <button type="button" className="btn btn--primary popover__done" onClick={filters.done}>
                  Done
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </header>
  );
}

/*
  The filter chips under the search box. They show while the box is in use and
  still empty: typing means you know what you want, so they get out of the way.
  They close when you click or Tab elsewhere, and on Escape (the focus goes
  back to the box, and a second Escape leaves it, as before).
*/
function useFilterPanel(text: string) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(false);
  const quiet = useRef(false); // focus we moved ourselves must not open it
  const open = wanted && text === '';

  useEffect(() => {
    if (!wanted) return;
    const leave = (event: Event) => {
      if (!boxRef.current?.contains(event.target as Node)) setWanted(false);
    };
    document.addEventListener('pointerdown', leave);
    document.addEventListener('focusin', leave);
    return () => {
      document.removeEventListener('pointerdown', leave);
      document.removeEventListener('focusin', leave);
    };
  }, [wanted]);

  function focusBox() {
    quiet.current = true;
    boxRef.current?.querySelector('input')?.focus();
    quiet.current = false;
  }

  /** Close, and leave the box too: with focus in it the keyboard stays up. */
  function done() {
    setWanted(false);
    document.getElementById('main')?.focus({ preventScroll: true });
  }

  const isBox = (target: EventTarget) => target instanceof HTMLInputElement;
  return {
    open,
    focusBox,
    done,
    boxProps: {
      ref: boxRef,
      onFocus: (event: { target: EventTarget }) => {
        if (isBox(event.target) && !quiet.current) setWanted(true);
      },
      // The box already had the focus: a click on it asks for the chips again.
      onClick: (event: { target: EventTarget }) => {
        if (isBox(event.target)) setWanted(true);
      },
      // Capture: before the box itself, which would lose the focus on Escape.
      onKeyDownCapture: (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setWanted(false);
        focusBox();
      },
    },
  };
}
