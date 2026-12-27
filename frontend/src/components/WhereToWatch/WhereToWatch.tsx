/*
  "Where to watch": which services list a film in your country. ReelMind does
  not stream, and TMDB gives no link per service, so there is exactly one
  outgoing link and its text says where it really goes.
*/
import { useRef, useState } from 'react';
import { getWatchOptions, type WatchOptions } from '../../api/providers';
import { useAsync } from '../../hooks/useAsync';
import { ErrorState } from '../ErrorState/ErrorState';
import { Modal } from '../Modal/Modal';
import '../Groups/shared.css';
import { countryName, countryOptions } from './countries';
import { PlatformRow } from './PlatformRow';
import { toSections, type Section } from './sections';
import { useWatchPrefs, type PreferredPlatform } from './useWatchPrefs';
import './WhereToWatch.css';

interface WhereToWatchProps {
  movieId: number;
  title: string;
  open: boolean;
  onClose: () => void;
}

export function WhereToWatch({ movieId, title, open, onClose }: WhereToWatchProps) {
  return (
    <Modal open={open} onClose={onClose} label={`Where to watch ${title}`} size="narrow">
      {/* Only mounted while open, so nothing is fetched until someone asks. */}
      {open && <WatchSheet movieId={movieId} title={title} />}
    </Modal>
  );
}

function WatchSheet({ movieId, title }: { movieId: number; title: string }) {
  const { country, setCountry, preferred, setPreferred } = useWatchPrefs();
  // Kept apart from the answer, so the country list doesn't vanish while the
  // next country loads. It is the same for every country of one film.
  const [regions, setRegions] = useState<string[]>([]);
  const selectRef = useRef<HTMLSelectElement>(null);

  const result = useAsync(async () => {
    const options = await getWatchOptions(movieId, country);
    setRegions(options.regions);
    // Sorted once per answer: re-sorting on click would move the row away
    // from under the cursor and the keyboard focus.
    return { options, sections: toSections(options, preferred?.id) };
  }, [movieId, country]);

  const place = countryName(country);
  let status = '';
  if (result.status === 'loading') status = 'Loading watch options…';
  if (result.status === 'success') {
    const count = new Set(result.data.sections.flatMap((s) => s.rows.map((row) => row.id))).size;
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
          <Listings {...result.data} place={place} country={country} preferred={preferred} onPrefer={setPreferred} />
        )}
      </div>
    </div>
  );
}

interface ListingsProps {
  options: WatchOptions;
  sections: Section[];
  country: string;
  /** The country's name. */
  place: string;
  preferred: PreferredPlatform | null;
  onPrefer: (platform: PreferredPlatform | null) => void;
}

function Listings({ options, sections, country, place, preferred, onPrefer }: ListingsProps) {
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

  const listed = sections.flatMap((s) => s.rows).find((row) => row.id === preferred?.id);

  return (
    <>
      {preferred && !listed && (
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
                  onPick={() => onPrefer(row.id === preferred?.id ? null : { id: row.id, name: row.name })}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="watch__credit">Availability data from JustWatch.</p>
      {options.link ? (
        <div className="watch__go">
          <p id="watch-how">
            {listed
              ? `This opens TMDB's page for the film, not ${listed.name} itself. Choose ${listed.name} there.`
              : "We don't have direct links to each service. TMDB's page lists them and links on."}
          </p>
          <a
            className="btn btn--primary"
            href={options.link}
            target="_blank"
            rel="noopener noreferrer"
            aria-describedby="watch-how"
          >
            {listed ? `Find ${listed.name} on TMDB (new tab)` : 'Open watch page on TMDB (new tab)'}
          </a>
        </div>
      ) : (
        <p className="watch__note">
          No watch page link for {place}. Search for the film in the service's own app or site.
        </p>
      )}
    </>
  );
}
