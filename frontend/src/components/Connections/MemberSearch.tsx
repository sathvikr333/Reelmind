import { useState } from 'react';
import { MIN_SEARCH_LENGTH, searchPeople } from '../../api/people';
import { useAsync } from '../../hooks/useAsync';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { Person, Relationship } from '../../types/social';
import { ConnectButton } from '../ConnectButton/ConnectButton';
import { ErrorState } from '../ErrorState/ErrorState';
import { PersonRow } from '../PersonRow/PersonRow';

interface MemberSearchProps {
  /** Changes made on this page, which are newer than the search answer. */
  known: ReadonlyMap<string, { relationship: Relationship }>;
  onChange: (person: Person, relationship: Relationship) => void;
}

export function MemberSearch({ known, onChange }: MemberSearchProps) {
  const [text, setText] = useState('');
  const typed = text.trim();
  const query = useDebouncedValue(typed, 300);
  const long = query.length >= MIN_SEARCH_LENGTH;
  // useAsync drops the answer to an older query, however late it arrives.
  const found = useAsync(() => (long ? searchPeople(query) : Promise.resolve([])), [query]);
  const waiting = typed !== query || found.status === 'loading';
  const results = !waiting && found.status === 'success' ? found.data : [];

  let status = '';
  if (typed.length < MIN_SEARCH_LENGTH) status = typed ? `Type at least ${MIN_SEARCH_LENGTH} characters.` : '';
  else if (waiting) status = 'Searching…';
  else if (found.status === 'success') {
    status =
      results.length === 0
        ? `No members found for “${query}”.`
        : `${results.length} ${results.length === 1 ? 'member' : 'members'} found.`;
  }

  return (
    <section className="card-panel connections__search" aria-labelledby="find-heading">
      <h2 id="find-heading" className="connections__heading">
        Find members
      </h2>
      <label className="field">
        <span>Search by name or username</span>
        <input type="search" autoComplete="off" maxLength={50} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <p className="note" role="status">
        {status}
      </p>
      {!waiting && found.status === 'error' && (
        <ErrorState message="Could not search right now." onRetry={found.reload} />
      )}
      {results.length > 0 && (
        <ul className="connections__list">
          {results.map((person) => (
            <li key={person.username}>
              <PersonRow person={person}>
                <ConnectButton
                  username={person.username}
                  name={person.displayName || person.username}
                  relationship={known.get(person.username)?.relationship ?? person.relationship}
                  onChange={(next) => onChange(person, next)}
                />
              </PersonRow>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
