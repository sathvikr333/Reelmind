import { useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { getGenres } from '../api/movies';
import { FilterChip } from '../components/FilterChip/FilterChip';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { Icon } from '../components/Icon';
import { useAuth } from '../context/authContext';
import type { SessionUser } from '../api/auth';
import { useAsync } from '../hooks/useAsync';
import './ProfilePage.css';

const STORAGE_KEY = 'reelmind.profile';

interface ProfileData {
  displayName: string;
  username: string;
  email: string;
  bio: string;
  favouriteGenres: string[];
  autoplayTrailers: boolean;
  hideSpoilers: boolean;
}

const DEFAULTS: ProfileData = {
  displayName: '',
  username: 'film_obsessed',
  email: '',
  bio: '',
  favouriteGenres: [],
  autoplayTrailers: true,
  hideSpoilers: true,
};

function loadProfile(user: SessionUser | null): ProfileData {
  // Start from what the (pretend) login knows, then layer anything saved here.
  const fromLogin = user ? { displayName: user.name, email: user.email } : {};
  try {
    return { ...DEFAULTS, ...fromLogin, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS, ...fromLogin };
  }
}

type Errors = Partial<Record<'displayName' | 'email', string>>;

function validate(profile: ProfileData): Errors {
  const errors: Errors = {};
  if (!profile.displayName.trim()) errors.displayName = 'Tell us what to call you.';
  if (!/^\S+@\S+\.\S+$/.test(profile.email.trim())) errors.email = 'Enter a valid email address.';
  return errors;
}

/*
  Personal info, account details and preferences, and nothing else.
  Statistics live on the Analytics page, on purpose.

  The form is "controlled": `draft` holds what the inputs show, and `saved`
  is what was last stored. The Save button is only enabled when they differ.
*/
export function ProfilePage() {
  const { user, openAuth } = useAuth();
  const [saved, setSaved] = useState<ProfileData>(() => loadProfile(user));
  const [draft, setDraft] = useState<ProfileData>(saved);
  const [errors, setErrors] = useState<Errors>({});
  const [justSaved, setJustSaved] = useState(false);
  const genres = useAsync(getGenres, []);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  function update<K extends keyof ProfileData>(key: K, value: ProfileData[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    setJustSaved(false);
  }

  function toggleGenre(name: string) {
    update(
      'favouriteGenres',
      draft.favouriteGenres.includes(name)
        ? draft.favouriteGenres.filter((g) => g !== name)
        : [...draft.favouriteGenres, name],
    );
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const found = validate(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    setSaved(draft);
    setJustSaved(true);
  }

  const initials = (draft.displayName.trim() || draft.username).slice(0, 2).toUpperCase();

  return (
    <section className="page profile">
      <PageHeader eyebrow="Profile" title="Your details" />

      {!user && (
        <div className="profile__guest">
          <p>You’re browsing as a guest. Sign in to personalise ReelMind.</p>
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

      <form className="profile__form" onSubmit={handleSubmit} noValidate>
        <div className="card-panel profile__identity">
          <div className="profile__avatar" aria-hidden="true">
            {initials}
          </div>
          <div>
            <p className="profile__name">{draft.displayName.trim() || 'New member'}</p>
            <p className="profile__handle">@{draft.username}</p>
          </div>
        </div>

        <fieldset className="card-panel">
          <legend>Personal information</legend>

          <label className="field">
            <span>Display name</span>
            <input
              value={draft.displayName}
              onChange={(e) => update('displayName', e.target.value)}
              aria-invalid={errors.displayName ? true : undefined}
              autoComplete="name"
            />
            {errors.displayName && <em role="alert">{errors.displayName}</em>}
          </label>

          <label className="field">
            <span>Bio</span>
            <textarea
              rows={3}
              maxLength={160}
              value={draft.bio}
              onChange={(e) => update('bio', e.target.value)}
              placeholder="One line about your taste in film"
            />
            <small>{draft.bio.length}/160</small>
          </label>
        </fieldset>

        <fieldset className="card-panel">
          <legend>Account</legend>

          <label className="field">
            <span>Username</span>
            <input value={draft.username} readOnly aria-describedby="username-hint" />
            <small id="username-hint">Usernames can’t be changed.</small>
          </label>

          <label className="field">
            <span>Email</span>
            <input
              type="email"
              value={draft.email}
              onChange={(e) => update('email', e.target.value)}
              aria-invalid={errors.email ? true : undefined}
              autoComplete="email"
            />
            {errors.email && <em role="alert">{errors.email}</em>}
          </label>
        </fieldset>

        <fieldset className="card-panel">
          <legend>Preferences</legend>

          <div className="field">
            <span>Favourite genres</span>
            <div className="profile__chips">
              {genres.status === 'success' &&
                genres.data.map((name) => (
                  <FilterChip
                    key={name}
                    label={name}
                    active={draft.favouriteGenres.includes(name)}
                    onToggle={() => toggleGenre(name)}
                  />
                ))}
            </div>
          </div>

          <label className="switch">
            <input
              type="checkbox"
              checked={draft.autoplayTrailers}
              onChange={(e) => update('autoplayTrailers', e.target.checked)}
            />
            <span className="switch__track" aria-hidden="true" />
            <span>
              Autoplay trailers
              <small>Start the trailer as soon as it opens.</small>
            </span>
          </label>

          <label className="switch">
            <input type="checkbox" checked={draft.hideSpoilers} onChange={(e) => update('hideSpoilers', e.target.checked)} />
            <span className="switch__track" aria-hidden="true" />
            <span>
              Hide spoilers in reviews
              <small>Blur review text until you tap it.</small>
            </span>
          </label>
        </fieldset>

        <div className="profile__actions">
          <button type="submit" className="btn btn--primary" disabled={!dirty}>
            Save changes
          </button>
          <button type="button" className="btn btn--ghost" disabled={!dirty} onClick={() => { setDraft(saved); setErrors({}); }}>
            Discard
          </button>
          <AnimatePresence>
            {justSaved && (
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
      </form>
    </section>
  );
}
