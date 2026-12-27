import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { SessionUser } from '../api/auth';
import { getProfile, ProfileError, updateProfile } from '../api/users';
import { AvatarEditor } from '../components/AvatarEditor/AvatarEditor';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { WakingNotice } from '../components/ErrorState/WakingNotice';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import './ProfilePage.css';

// Same limits as backend/app/models.py (DISPLAY_NAME_MAX, BIO_MAX).
const DISPLAY_NAME_MAX = 50;
const BIO_MAX = 300;
// Same rule as Username in backend/app/schemas.py.
const USERNAME_MAX = 30;
const USERNAME = /^[A-Za-z0-9_]{3,30}$/;

/*
  Your public profile: photo, username, display name and bio, saved on the server and
  shown on /u/<username>. Account and viewing settings live in /settings.
*/
export function ProfilePage() {
  const { user, checking, reconnecting, openAuth } = useAuth();
  useDocumentTitle('Profile');

  if (!user) {
    return (
      <section className="page profile">
        <PageHeader eyebrow="Profile" title="Your details" />
        {!checking && !reconnecting && (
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
  // By id: saving a new username must not load everything again and throw
  // away what you are typing.
  const profile = useAsync(() => getProfile(user.name), [user.id]);
  if (profile.status !== 'success' || !profile.data) {
    return (
      <section className="page profile" aria-busy={profile.status === 'loading'}>
        <PageHeader eyebrow="Profile" title="Your details" />
        {profile.status === 'loading' ? (
          <WakingNotice />
        ) : (
          // An empty form here could look like your profile was wiped.
          <ErrorState message="Couldn’t load your profile from the server." onRetry={profile.reload} />
        )}
      </section>
    );
  }
  const { displayName, bio } = profile.data;
  return (
    <ProfileForm user={user} initial={{ username: user.name, displayName: displayName ?? '', bio: bio ?? '' }} />
  );
}

interface PublicFields {
  username: string;
  displayName: string;
  bio: string;
}

function ProfileForm({ user, initial }: { user: SessionUser; initial: PublicFields }) {
  const [saved, setSaved] = useState<PublicFields>(initial);
  const [draft, setDraft] = useState<PublicFields>(initial);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<ProfileError | null>(null);
  const usernameInput = useRef<HTMLInputElement>(null);
  const { updateUser } = useAuth();

  const dirty =
    draft.username.trim() !== saved.username ||
    draft.displayName.trim() !== saved.displayName ||
    draft.bio.trim() !== saved.bio;

  function update<K extends keyof PublicFields>(key: K, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    setJustSaved(false);
    if (key === 'username' && error?.field === 'username') setError(null);
  }

  function fail(problem: ProfileError) {
    setError(problem);
    if (problem.field === 'username') usernameInput.current?.focus();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    const sent = draft;
    const next = { username: draft.username.trim(), displayName: draft.displayName.trim(), bio: draft.bio.trim() };
    if (next.username !== saved.username && !USERNAME.test(next.username)) {
      fail(new ProfileError('Use 3 to 30 letters, digits or underscores.', 'username'));
      return;
    }
    setSaving(true);
    setJustSaved(false);
    setError(null);
    try {
      // Only the fields that changed are sent (PATCH semantics).
      const me = await updateProfile({
        ...(next.username !== saved.username && { username: next.username }),
        ...(next.displayName !== saved.displayName && { displayName: next.displayName }),
        ...(next.bio !== saved.bio && { bio: next.bio }),
      });
      updateUser(me); // the header and every link to you change at once
      next.username = me.name;
      next.displayName = me.displayName ?? '';
      setSaved(next);
      // Tidy up what was sent, but keep anything typed while it was saving.
      setDraft((d) => ({
        username: d.username === sent.username ? next.username : d.username,
        displayName: d.displayName === sent.displayName ? next.displayName : d.displayName,
        bio: d.bio === sent.bio ? next.bio : d.bio,
      }));
      setJustSaved(true);
    } catch (problem) {
      fail(problem instanceof ProfileError ? problem : new ProfileError('Could not save. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="page profile">
      <PageHeader eyebrow="Profile" title="Your details" />

      <div className="profile__form">
        <div className="card-panel profile__identity">
          <div>
            <p className="profile__name">{draft.displayName.trim() || user.name}</p>
            <p className="profile__handle">
              @{user.name} · <Link to={`/u/${user.name}`}>View public profile</Link>
            </p>
          </div>
        </div>

        {/* Outside the form below: its dialog buttons must not submit it. */}
        <AvatarEditor />

        <form onSubmit={handleSubmit} noValidate>
          <fieldset className="card-panel">
            <legend>Public profile</legend>

            <div className="field">
              <span>
                <label htmlFor="username">Username</label>
              </span>
              <input
                ref={usernameInput}
                id="username"
                value={draft.username}
                maxLength={USERNAME_MAX}
                onChange={(e) => update('username', e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={error?.field === 'username' || undefined}
                aria-describedby={error?.field === 'username' ? 'username-hint profile-error' : 'username-hint'}
              />
              <small id="username-hint">
                Your profile’s address: /u/{draft.username.trim() || user.name}. Old links to your profile stop working
                when you change it.
              </small>
            </div>

            <div className="field">
              <span>
                <label htmlFor="display-name">Display name</label>
              </span>
              <input
                id="display-name"
                value={draft.displayName}
                maxLength={DISPLAY_NAME_MAX}
                onChange={(e) => update('displayName', e.target.value)}
                placeholder={user.name}
                autoComplete="name"
                aria-describedby="display-name-hint"
              />
              <small id="display-name-hint">
                Shown instead of your username on your profile. Leave empty to use @{user.name}.
              </small>
            </div>

            <div className="field">
              <span>
                <label htmlFor="bio">Bio</label>
              </span>
              <textarea
                id="bio"
                rows={3}
                maxLength={BIO_MAX}
                value={draft.bio}
                onChange={(e) => update('bio', e.target.value)}
                placeholder="One line about your taste in film"
                aria-describedby="bio-count"
              />
              <small id="bio-count">
                {draft.bio.length}/{BIO_MAX}
              </small>
            </div>

            <div className="profile__actions">
              <button type="submit" className="btn btn--primary" aria-disabled={!dirty || saving || undefined}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                aria-disabled={!dirty || saving || undefined}
                onClick={() => {
                  if (!dirty || saving) return;
                  setDraft(saved);
                  setError(null);
                }}
              >
                Discard
              </button>
              <span className="profile__saved" role="status">
                {justSaved && (
                  <>
                    <Icon name="check" /> Saved
                  </>
                )}
              </span>
            </div>
            {error && (
              <p id="profile-error" className="profile__error" role="alert">
                {error.message}
              </p>
            )}
          </fieldset>
        </form>

        <div className="card-panel">
          <p className="profile__hint">
            Email, password, privacy, notifications and viewing preferences are in Settings.
          </p>
          <Link to="/settings" className="btn btn--ghost">
            Open settings
          </Link>
        </div>
      </div>
    </section>
  );
}
