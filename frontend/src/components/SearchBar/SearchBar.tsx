import { useEffect, useRef } from 'react';
import { Icon } from '../Icon';
import './SearchBar.css';

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  /** True while a search is pending or running: shows the progress line. */
  busy?: boolean;
  placeholder?: string;
  /** 'compact' is the slimmer version used in the top header. */
  size?: 'default' | 'compact';
}

/*
  A controlled input: the parent owns `value`, this component only shows it
  and reports changes. It also owns two small behaviours that belong to a
  search box wherever it is used:
    - pressing "/" anywhere on the page focuses it (like GitHub or YouTube)
    - pressing Escape clears it, and a second Escape leaves the box
*/
export function SearchBar({
  value,
  onChange,
  busy = false,
  placeholder = 'Search films, directors, actors',
  size = 'default',
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      // Don't steal "/" while the user is typing somewhere else.
      const target = event.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
      event.preventDefault();
      inputRef.current?.focus();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  return (
    <div className={`search${size === 'compact' ? ' search--compact' : ''}`} role="search">
      <div className="search__field">
        <span className="search__icon">
          <Icon name="search" />
        </span>

        <input
          ref={inputRef}
          type="search"
          className="search__input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            if (value) onChange('');
            else inputRef.current?.blur();
          }}
          placeholder={placeholder}
          aria-label="Search films"
          autoComplete="off"
          spellCheck={false}
        />

        {value ? (
          <button type="button" className="search__clear" onClick={() => onChange('')} aria-label="Clear search">
            <Icon name="close" />
          </button>
        ) : (
          <kbd className="search__kbd" aria-hidden="true">
            /
          </kbd>
        )}

        <span className={`search__progress${busy ? ' is-busy' : ''}`} aria-hidden="true" />
      </div>
    </div>
  );
}
