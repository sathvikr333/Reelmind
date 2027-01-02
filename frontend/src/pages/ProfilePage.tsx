import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { SessionUser } from '../api/auth';
import { ApiError } from '../api/client';
import { getProfile, updateProfile } from '../api/users';
import { AvatarEditor } from '../components/AvatarEditor/AvatarEditor';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { Field, FormMessage } from '../components/Field/Field';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { Box, Line, Loading } from '../components/Skeleton/Skeleton';
import { useAuth } from '../context/authContext';
import { useAsync } from '../hooks/useAsync';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormErrors } from '../hooks/useFormErrors';
import { atField, explainError, waitText, type FieldMap } from '../utils/explainError';
import { atMost, BIO_MAX, DISPLAY_NAME_MAX, username as usernameRule, USERNAME_RULE } from '../utils/rules';
import './ProfilePage.css';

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
        {checking || reconnecting ? (
          <ProfileSkeleton />
        ) : (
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
          <ProfileSkeleton />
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

/* The form's panels, about as high as they will be. */
function ProfileSkeleton() {
  const field = (label: number, height: number, longHint = false) => (
    <div className="field">
      <span>
        <Line width={label} />
      </span>
      <Box width="100%" height={height} />
      <small>
        <Line width="70%" />
        {longHint && <Line phone />}
        {longHint && <Line phone width="60%" />}
      </small>
    </div>
  );
  return (
    <Loading what="your profile">
      <div className="profile__form">
        <div className="card-panel profile__identity">
          <div className="skeleton-fill">
            <div className="profile__name">
              <Line width={160} />
            </div>
            <Line width={240} />
          </div>
        </div>
        <div className="card-panel avatar-editor">
          <Box width={96} height={96} round />
          <div className="avatar-editor__main">
            <div className="avatar-editor__title">
              <Line width={130} />
            </div>
            <div className="avatar-editor__hint">
              <Line width="80%" />
            </div>
            <div className="avatar-editor__actions">
              <Box width={140} height={48} />
            </div>
          </div>
        </div>
        <div className="card-panel">
          <div className="field">
            <Line width={120} />
          </div>
          {field(80, 50, true)}
          {field(100, 50, true)}
          {field(40, 100)}
          <div className="profile__actions">
            <Box width={150} height={48} />
            <Box width={110} height={48} />
          </div>
        </div>
        <div className="card-panel">
          <div className="profile__hint">
            <Line width="80%" />
            <Line phone width="60%" />
          </div>
          <Box width={140} height={48} />
        </div>
      </div>
    </Loading>
  );
}

interface PublicFields {
  username: string;
  displayName: string;
  bio: string;
}

const SERVER_FIELDS: FieldMap<keyof PublicFields> = {
  username: { field: 'username', text: USERNAME_RULE },
  display_name: { field: 'displayName', text: `Use at most ${DISPLAY_NAME_MAX} characters.` },
  bio: { field: 'bio', text: `Use at most ${BIO_MAX} characters.` },
};

function explain(error: unknown) {
  if (error instanceof ApiError && error.status === 409) {
    return atField<keyof PublicFields>('username', 'That username is taken. Try another one.');
  }
  if (error instanceof ApiError && error.status === 429) {
    // Only a new username is limited; the rest can still be saved without it.
    return atField<keyof PublicFields>('username', `Too many username changes or tries. ${waitText(error.retryAfter)}`);
  }
  return explainError(error, SERVER_FIELDS);
}

function ProfileForm({ user, initial }: { user: SessionUser; initial: PublicFields }) {
  const [saved, setSaved] = useState<PublicFields>(initial);
  const [draft, setDraft] = useState<PublicFields>(initial);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const { updateUser } = useAuth();

  const dirty =
    draft.username.trim() !== saved.username ||
    draft.displayName.trim() !== saved.displayName ||
    draft.bio.trim() !== saved.bio;

  const errors = useFormErrors<keyof PublicFields>({
    // A name from before today's rule stays valid until it is changed.
    username: draft.username.trim() === saved.username ? '' : usernameRule(draft.username),
    displayName: atMost(draft.displayName, DISPLAY_NAME_MAX),
    bio: atMost(draft.bio, BIO_MAX),
  });

  /** What every field needs to show its value and its mistake. */
  const field = (key: keyof PublicFields) => ({
    value: draft[key],
    onChange: (value: string) => {
      setDraft((d) => ({ ...d, [key]: value }));
      setJustSaved(false);
      errors.changed(key);
    },
    onLeave: () => errors.leave(key, draft[key]),
    error: errors.errorOf(key),
  });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty || !errors.check()) return;
    const sent = draft;
    const next = { username: draft.username.trim(), displayName: draft.displayName.trim(), bio: draft.bio.trim() };
    setSaving(true);
    setJustSaved(false);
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
      errors.fail(problem, explain(problem));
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

        <form ref={errors.form} onSubmit={handleSubmit} noValidate>
          <fieldset className="card-panel">
            <legend>Public profile</legend>

            <Field
              id="username"
              label="Username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              hint={
                <>
                  Your profile’s address: /u/{draft.username.trim() || user.name}. Old links to your profile stop working
                  when you change it.
                </>
              }
              {...field('username')}
            />
            <Field
              id="display-name"
              label="Display name"
              autoComplete="name"
              placeholder={user.name}
              max={DISPLAY_NAME_MAX}
              hint={<>Shown instead of your username on your profile. Leave empty to use @{user.name}.</>}
              {...field('displayName')}
            />
            <Field
              id="bio"
              label="Bio"
              rows={3}
              placeholder="One line about your taste in film"
              max={BIO_MAX}
              {...field('bio')}
            />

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
                  errors.reset();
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
            <div className="profile__problem">
              <FormMessage message={errors.message} reference={errors.reference} />
            </div>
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
