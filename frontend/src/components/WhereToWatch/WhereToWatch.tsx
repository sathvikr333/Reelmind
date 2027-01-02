/*
  "Where to watch": which services list a film in your country. ReelMind does
  not stream: each row leads to the service itself, and its text says whether
  that is the film's own page or only a search there.
*/
import { useRef, useState } from 'react';
import type { WatchOptions } from '../../api/providers';
import { ErrorState } from '../ErrorState/ErrorState';
import { Modal } from '../Modal/Modal';
import '../Groups/shared.css';
import { countryName, countryOptions } from './countries';
import { PlatformRow } from './PlatformRow';
import { allPlatforms, toSections, type Row } from './sections';
import type { WatchState } from './useWatchOptions';
import type { PreferredPlatform } from './useWatchPrefs';
import './WhereToWatch.css';

interface WhereToWatchProps {
  title: string;
  /** From useWatchOptions, shared with the button that opens this. */
  watch: WatchState;
  open: boolean;
  onClose: () => void;
}

export function WhereToWatch({ title, watch, open, onClose }: WhereToWatchProps) {
  return (
    <Modal open={open} onClose={onClose} label={`Where to watch ${title}`} size="narrow">
      {open && <WatchSheet title={title} watch={watch} />}
    </Modal>
  );
}

function WatchSheet({ title, watch }: { title: string; watch: WatchState }) {
  const { country, setCountry, preferred, setPreferred, regions, result } = watch;
  const selectRef = useRef<HTMLSelectElement>(null);

  const place = countryName(country);
  let status = '';
  if (result.status === 'loading') status = 'Loading watch options…';
  if (result.status === 'success') {
    const count = allPlatforms(result.data).length;
    status = `${count} ${count === 1 ? 'platform' : 'platforms'} listed in ${place}.`;
  }

  function retry() {
    // The "Try again" button is about to disappear: move focus somewhere that stays.
    selectRef.current?.focus();
    result.reload();
  }

  return (
    <div className="sheet watch">
      <h2 className="sheet__title">Where to watch</h2>
      <p className="watch__film">{title}</p>
      <label className="field">
        <span>Country</span>
        <select ref={selectRef} value={country} onChange={(event) => setCountry(event.target.value)}>
          {countryOptions(regions, country).map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="visually-hidden" role="status">
        {status}
      </p>

      <div className="watch__body" aria-busy={result.status === 'loading'}>
        {result.status === 'loading' && (
          <div className="watch__loading" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}
        {result.status === 'error' && <ErrorState message="Could not load where to watch." onRetry={retry} />}
        {result.status === 'success' && (
          <Listings
            key={country}
            options={result.data}
            place={place}
            country={country}
            preferred={preferred}
            onPrefer={setPreferred}
          />
        )}
      </div>
    </div>
  );
}

/** What the rows can't do, in one sentence. Null when every row opens the film. */
function linkNote(rows: Row[]): string | null {
  const search = rows.some((row) => row.urlKind === 'search');
  const none = rows.some((row) => !row.url);
  if (search && none) {
    return '“Search there” opens the service’s own search. For “No direct link”, look for the film in that service’s app or site.';
  }
  if (search) return '“Search there” opens the service’s own search, because we don’t have the film’s exact page.';
  if (none) return 'For “No direct link”, look for the film in that service’s app or site.';
  return null;
}

interface ListingsProps {
  options: WatchOptions;
  country: string;
  /** The country's name. */
  place: string;
  preferred: PreferredPlatform | null;
  onPrefer: (platform: PreferredPlatform | null) => void;
}

function Listings({ options, country, place, preferred, onPrefer }: ListingsProps) {
  // Sorted once, when the list appears: re-sorting on click would move the row
  // away from under the cursor and the keyboard focus.
  const [sections] = useState(() => toSections(options, preferred?.id));

  if (sections.length === 0) {
    return (
      <>
        <p className="watch__note">
          {options.regions.some((region) => region !== country)
            ? `Not listed in ${place}. It's listed in other countries; pick one above to see. That doesn't mean you can watch it from here.`
            : 'No watch listings for this film yet.'}
        </p>
        <p className="watch__credit">Availability data from JustWatch.</p>
      </>
    );
  }

  const rows = sections.flatMap((section) => section.rows);
  const note = linkNote(rows);

  return (
    <>
      {preferred && !rows.some((row) => row.id === preferred.id) && (
        <p className="watch__note">
          {preferred.name}, your preferred platform, isn't listed for this film in {place}.
        </p>
      )}
      {sections.map((section) => (
        <section key={section.key} className="watch__group" aria-labelledby={`watch-${section.key}`}>
          <h3 id={`watch-${section.key}`}>{section.title}</h3>
          <p className="watch__hint">{section.hint}</p>
          <ul>
            {section.rows.map((row) => (
              <li key={row.id}>
                <PlatformRow
                  row={row}
                  preferred={row.id === preferred?.id}
                  onPrefer={() => onPrefer(row.id === preferred?.id ? null : { id: row.id, name: row.name })}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {note && <p className="watch__note watch__note--small">{note}</p>}
      <p className="watch__credit">Availability data from JustWatch, links from Wikidata.</p>
    </>
  );
}
