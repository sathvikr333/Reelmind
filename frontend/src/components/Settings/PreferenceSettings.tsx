import { getGenres } from '../../api/movies';
import { useAuth } from '../../context/authContext';
import { usePreferences } from '../../context/preferencesContext';
import { useAsync } from '../../hooks/useAsync';
import { ErrorState } from '../ErrorState/ErrorState';
import { FilterChip } from '../FilterChip/FilterChip';
import { Icon } from '../Icon';
import { Switch } from '../Switch/Switch';
import { SaveNote } from './SaveNote';
import { usePreferenceSaver } from './usePreferenceSaver';

const THEMES = [
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'system', label: 'Match my device', icon: 'screen' },
] as const;

const MAX_GENRES = 20; // same limit as backend/app/schemas.py

export function PreferenceSettings() {
  const { user, checking } = useAuth();
  const { status, retry } = usePreferences();
  const { shown, notes, choose } = usePreferenceSaver();
  const genres = useAsync(getGenres, []);

  // While sign-in is being checked, don't offer a guest's switches to a member.
  if (checking || status === 'loading') return <p className="settings__note">Loading your preferences…</p>;
  if (status === 'error') return <ErrorState message="Couldn’t load your preferences." onRetry={retry} />;

  const chosen = shown.favouriteGenres;
  const full = chosen.length >= MAX_GENRES;
  const toggle = (name: string) => {
    if (chosen.includes(name)) choose('favouriteGenres', chosen.filter((g) => g !== name));
    else if (!full) choose('favouriteGenres', [...chosen, name]);
  };
  const switches = [
    { key: 'autoplayTrailers', label: 'Autoplay trailers', hint: 'Start a trailer as soon as it opens.' },
    { key: 'hideSpoilers', label: 'Hide spoilers', hint: 'Keep reviews marked as spoilers hidden until you ask.' },
    { key: 'reduceMotion', label: 'Reduce motion', hint: 'Turn off most movement and 3D effects.' },
  ] as const;

  return (
    <>
      <div className="card-panel">
        <p className="settings__note">
          {user ? 'Saved to your account, straight away.' : 'Saved in this browser, straight away.'}
        </p>
        <fieldset className="theme-choice">
          <legend>Theme</legend>
          {THEMES.map(({ value, label, icon }) => (
            <label key={value} className="theme-choice__option">
              <input
                type="radio"
                name="theme"
                value={value}
                checked={shown.theme === value}
                onChange={() => choose('theme', value)}
              />
              <Icon name={icon} />
              {label}
            </label>
          ))}
        </fieldset>
        <SaveNote state={notes.theme} />
        {switches.map(({ key, label, hint }) => (
          <div className="setting" key={key}>
            <Switch label={label} hint={hint} checked={shown[key]} onChange={(on) => choose(key, on)} />
            <SaveNote state={notes[key]} />
          </div>
        ))}
      </div>

      <div className="card-panel">
        <h3 className="settings__heading" id="genres-title">
          Favourite genres
        </h3>
        <p className="settings__note">
          Your home page gets a row of films from the first three you pick. Up to {MAX_GENRES}.
        </p>
        {genres.status === 'loading' && <p className="settings__note">Loading genres…</p>}
        {genres.status === 'error' && <ErrorState message="Couldn’t load the genres." onRetry={genres.reload} />}
        {genres.status === 'success' && genres.data.length === 0 && <p className="settings__note">No genres yet.</p>}
        {genres.status === 'success' && (
          <div className="settings__chips" role="group" aria-labelledby="genres-title">
            {genres.data.map((name) => (
              <FilterChip key={name} label={name} active={chosen.includes(name)} onToggle={() => toggle(name)} />
            ))}
          </div>
        )}
        {full && <p className="settings__note">That’s {MAX_GENRES}: remove one to pick another.</p>}
        <SaveNote state={notes.favouriteGenres} />
      </div>
    </>
  );
}
