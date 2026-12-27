import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import type { SessionUser } from '../api/auth';
import { getGenres } from '../api/movies';
import { getProfile, updateProfile } from '../api/users';
import { FilterChip } from '../components/FilterChip/FilterChip';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { useLocalStorage } from '../hooks/useLocalStorage';
import './ProfilePage.css';

// Same limits as backend/app/models.py (DISPLAY_NAME_MAX, BIO_MAX).
const DISPLAY_NAME_MAX = 50;
const BIO_MAX = 300;

/** Viewing preferences: they belong to this browser, so they stay in localStorage. */
interface Preferences {
  favouriteGenres: string[];
  autoplayTrailers: boolean;
  hideSpoilers: boolean;
}

const DEFAULT_PREFS: Preferences = { favouriteGenres: [], autoplayTrailers: true, hideSpoilers: true };

/*
  Your account settings. The display name and bio are part of your PUBLIC
  profile, so they are saved on the server (PATCH /users/me) and shown on
  /u/<username>. Viewing preferences are saved in this browser only.
*/
export function ProfilePage() {
  const { user, checking, openAuth } = useAuth();

  if (!user) {
    return (
      <section className="page profile">
        <PageHeader eyebrow="Profile" title="Your details" />
        {!checking && (
          <div className="profile__guest">
            <p>You’re browsing as a guest. Sign in to set up your profile.</p>
            <div>
              <button type="button" className="btn btn--primary" onClick={() => openAuth('login')}>
                Log in
              </button>
              <button type="button" className="btn btn--ghost" onClick={() => openAuth('signup')}>
                Sign up
              </button>
            </div>
          </div>
        )}
      </section>
    );
  }
  return <ProfileLoader key={user.id} user={user} />;
}

function ProfileLoader({ user }: { user: SessionUser }) {
  const profile = useAsync(() => getProfile(user.name), [user.name]);
  if (profile.status === 'loading') {
    return (
      <section className="page profile" aria-busy="true">
        <PageHeader eyebrow="Profile" title="Your details" />
      </section>
    );
  }
  const data = profile.status === 'success' ? profile.data : undefined;
  return (
    <ProfileForm
      user={user}
      initial={{ displayName: data?.displayName ?? '', bio: data?.bio ?? '' }}
      loadFailed={profile.status === 'error'}
    />
  );
}

interface PublicFields {
  displayName: string;
  bio: string;
}

type Status = 'idle' | 'saving' | 'saved';

function ProfileForm({ user, initial, loadFailed }: { user: SessionUser; initial: PublicFields; loadFailed: boolean }) {
  const [saved, setSaved] = useState<PublicFields>(initial);
  const [draft, setDraft] = useState<PublicFields>(initial);
  const [prefs, setPrefs] = useLocalStorage<Preferences>('reelmind.preferences', DEFAULT_PREFS);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState(loadFailed ? 'Couldn’t load your profile from the server.' : '');
  const genres = useAsync(getGenres, []);

  const dirty = draft.displayName.trim() !== saved.displayName || draft.bio.trim() !== saved.bio;

  function update<K extends keyof PublicFields>(key: K, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    setStatus('idle');
  }

  function toggleGenre(name: string) {
    setPrefs((p) => ({
      ...p,
      favouriteGenres: p.favouriteGenres.includes(name)
        ? p.favouriteGenres.filter((g) => g !== name)
        : [...p.favouriteGenres, name],
    }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const next = { displayName: draft.displayName.trim(), bio: draft.bio.trim() };
    setStatus('saving');
    setError('');
    try {
      // Only the fields that changed are sent (PATCH semantics).
      await updateProfile({
        ...(next.displayName !== saved.displayName && { displayName: next.displayName }),
        ...(next.bio !== saved.bio && { bio: next.bio }),
      });
      setSaved(next);
      setDraft(next);
      setStatus('saved');
    } catch {
      setError('Could not save. Check your connection and try again.');
      setStatus('idle');
    }
  }

  const initials = (draft.displayName.trim() || user.name).slice(0, 2).toUpperCase();

  return (
    <section className="page profile">
      <PageHeader eyebrow="Profile" title="Your details" />

      <form className="profile__form" onSubmit={handleSubmit} noValidate>
        <div className="card-panel profile__identity">
          <div className="profile__avatar" aria-hidden="true">
            {initials}
          </div>
          <div>
            <p className="profile__name">{draft.displayName.trim() || user.name}</p>
            <p className="profile__handle">
              @{user.name} · <Link to={`/u/${user.name}`}>View public profile</Link>
            </p>
          </div>
        </div>

        <fieldset className="card-panel">
          <legend>Public profile</legend>

          <label className="field">
            <span>Display name</span>
            <input
              value={draft.displayName}
              maxLength={DISPLAY_NAME_MAX}
              onChange={(e) => update('displayName', e.target.value)}
              placeholder={user.name}
              autoComplete="name"
            />
            <small>Shown instead of your username on your profile. Leave empty to use @{user.name}.</small>
          </label>

          <label className="field">
            <span>Bio</span>
            <textarea
              rows={3}
              maxLength={BIO_MAX}
              value={draft.bio}
              onChange={(e) => update('bio', e.target.value)}
              placeholder="One line about your taste in film"
            />
            <small>
              {draft.bio.length}/{BIO_MAX}
            </small>
          </label>

          <div className="profile__actions">
            <button type="submit" className="btn btn--primary" disabled={!dirty || status === 'saving'}>
              {status === 'saving' ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={!dirty || status === 'saving'}
              onClick={() => {
                setDraft(saved);
                setError('');
              }}
            >
              Discard
            </button>
            <AnimatePresence>
              {status === 'saved' && (
                <motion.span
                  className="profile__saved"
                  role="status"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0 }}
                >
                  <Icon name="check" /> Saved
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          {error && (
            <p className="profile__error" role="alert">
              {error}
            </p>
          )}
        </fieldset>

        <fieldset className="card-panel">
          <legend>Account</legend>

          <label className="field">
            <span>Username</span>
            <input value={user.name} readOnly aria-describedby="username-hint" />
            <small id="username-hint">Usernames can’t be changed.</small>
          </label>

          <label className="field">
            <span>Email</span>
            <input type="email" value={user.email} readOnly aria-describedby="email-hint" />
            <small id="email-hint">Private: never shown on your profile.</small>
          </label>
        </fieldset>

        <fieldset className="card-panel">
          <legend>Preferences</legend>
          <p className="profile__hint">Saved in this browser, straight away.</p>

          <div className="field">
            <span>Favourite genres</span>
            <div className="profile__chips">
              {genres.status === 'success' &&
                genres.data.map((name) => (
                  <FilterChip
                    key={name}
                    label={name}
                    active={prefs.favouriteGenres.includes(name)}
                    onToggle={() => toggleGenre(name)}
                  />
                ))}
            </div>
          </div>

          <label className="switch">
            <input
              type="checkbox"
              checked={prefs.autoplayTrailers}
              onChange={(e) => setPrefs((p) => ({ ...p, autoplayTrailers: e.target.checked }))}
            />
            <span className="switch__track" aria-hidden="true" />
            <span>
              Autoplay trailers
              <small>Start the trailer as soon as it opens.</small>
            </span>
          </label>

          <label className="switch">
            <input
              type="checkbox"
              checked={prefs.hideSpoilers}
              onChange={(e) => setPrefs((p) => ({ ...p, hideSpoilers: e.target.checked }))}
            />
            <span className="switch__track" aria-hidden="true" />
            <span>
              Hide spoilers in reviews
              <small>Blur review text until you tap it.</small>
            </span>
          </label>
        </fieldset>
      </form>
    </section>
  );
}
