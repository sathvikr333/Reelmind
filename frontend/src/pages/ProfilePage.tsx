import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { SessionUser } from '../api/auth';
import { getProfile, updateProfile } from '../api/users';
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

/*
  Your public profile: photo, display name and bio, saved on the server and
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
  const profile = useAsync(() => getProfile(user.name), [user.name]);
  if (profile.status !== 'success') {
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
  const data = profile.data;
  return <ProfileForm user={user} initial={{ displayName: data?.displayName ?? '', bio: data?.bio ?? '' }} />;
}

interface PublicFields {
  displayName: string;
  bio: string;
}

function ProfileForm({ user, initial }: { user: SessionUser; initial: PublicFields }) {
  const [saved, setSaved] = useState<PublicFields>(initial);
  const [draft, setDraft] = useState<PublicFields>(initial);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState('');
  const { updateUser } = useAuth();

  const dirty = draft.displayName.trim() !== saved.displayName || draft.bio.trim() !== saved.bio;

  function update<K extends keyof PublicFields>(key: K, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    setJustSaved(false);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    const sent = draft;
    const next = { displayName: draft.displayName.trim(), bio: draft.bio.trim() };
    setSaving(true);
    setJustSaved(false);
    setError('');
    try {
      // Only the fields that changed are sent (PATCH semantics).
      await updateProfile({
        ...(next.displayName !== saved.displayName && { displayName: next.displayName }),
        ...(next.bio !== saved.bio && { bio: next.bio }),
      });
      updateUser({ displayName: next.displayName || null }); // the header changes at once
      setSaved(next);
      // Tidy up what was sent, but keep anything typed while it was saving.
      setDraft((d) => ({
        displayName: d.displayName === sent.displayName ? next.displayName : d.displayName,
        bio: d.bio === sent.bio ? next.bio : d.bio,
      }));
      setJustSaved(true);
    } catch {
      setError('Could not save. Check your connection and try again.');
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
                  setError('');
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
              <p className="profile__error" role="alert">
                {error}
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
