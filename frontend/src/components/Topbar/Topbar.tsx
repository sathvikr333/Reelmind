import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSearchActions, useSearchFilters } from '../../hooks/useSearchFilters';
import { Logo } from '../Logo/Logo';
import { NotificationBell } from '../Notifications/NotificationBell';
import { SearchBar } from '../SearchBar/SearchBar';
import { FilterPopover } from './FilterPopover';
import { ProfileMenu } from './ProfileMenu';
import './Topbar.css';

/*
  The header: brand (phones only), search, filters and the account menu.
  It lives in AppShell, outside the page, so it stays put while pages change
  and search works from every page.
*/
export function Topbar() {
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

  return (
    <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
      <Link to="/" className="topbar__brand" aria-label="ReelMind home">
        <Logo />
      </Link>

      <div className="topbar__search">
        <SearchBar
          size="compact"
          value={text}
          onChange={setText}
          busy={busy}
          placeholder={isPhone ? 'Search' : 'Search films, directors, actors'}
        />
      </div>

      <FilterPopover />
      <NotificationBell />
      <ProfileMenu />
    </header>
  );
}
