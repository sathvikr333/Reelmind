import { useRef, useState } from 'react';
import { getSessionUserId } from '../../api/client';
import { getSettings, savePrivacy } from '../../api/settings';
import { useAsync } from '../../hooks/useAsync';
import type { PrivacySettings, Visibility } from '../../types/settings';
import { latestQueue } from '../../utils/latestQueue';
import { ErrorState } from '../ErrorState/ErrorState';
import { WakingNotice } from '../ErrorState/WakingNotice';
import { Switch } from '../Switch/Switch';
import { BlockedMembers } from './BlockedMembers';
import { SaveNote, type SaveState } from './SaveNote';

type Key = keyof PrivacySettings;
type VisibilityKey = Extract<Key, `${string}Visibility`>;

// What each setting does, as the server enforces it (backend/app/privacy.py).
const VISIBILITY: { key: VisibilityKey; label: string; hint: string }[] = [
  {
    key: 'profileVisibility',
    label: 'Profile',
    hint: 'Who can open your profile. A closed profile still shows your name and picture, but closes every section below.',
  },
  { key: 'watchlistVisibility', label: 'Watchlist', hint: 'The films you want to watch.' },
  { key: 'watchedVisibility', label: 'Watched films and diary', hint: 'Your diary and the statistics built from it.' },
  {
    key: 'ratingsVisibility',
    label: 'Ratings',
    hint: 'Your scores on your profile and beside your reviews. Film averages still include them, without your name.',
  },
  { key: 'reviewsVisibility', label: 'Reviews', hint: 'Your reviews, on your profile and on film pages.' },
  { key: 'connectionsVisibility', label: 'Connections', hint: 'The list of people you are connected with.' },
];

export function PrivacySettingsPanel() {
  const settings = useAsync(getSettings, []);
  if (settings.status === 'loading') {
    return (
      <>
        <p className="settings__note">Loading your privacy settings…</p>
        <WakingNotice />
      </>
    );
  }
  if (settings.status === 'error') {
    return <ErrorState message="Couldn’t load your privacy settings." onRetry={settings.reload} />;
  }
  return (
    <>
      <PrivacyForm initial={settings.data.privacy} />
      <BlockedMembers />
    </>
  );
}

function PrivacyForm({ initial }: { initial: PrivacySettings }) {
  const [values, setValues] = useState(initial);
  const [notes, setNotes] = useState<Partial<Record<Key, SaveState>>>({});
  const confirmed = useRef({ ...initial }); // what the server is known to have
  const wanted = useRef({ ...initial }); // your latest choice
  const [userId] = useState(getSessionUserId);

  // One request at a time, so the server ends up with your last choice.
  // Made on the first change, not while rendering (it reads the refs).
  const queue = useRef<ReturnType<typeof latestQueue<Key, PrivacySettings[Key]>>>(null);
  const createQueue = () =>
    latestQueue<Key, PrivacySettings[Key]>(
      async (key, value) => {
        if (getSessionUserId() !== userId) return;
        await savePrivacy({ [key]: value });
        Object.assign(confirmed.current, { [key]: value });
        if (wanted.current[key] === value) setNotes((n) => ({ ...n, [key]: 'saved' }));
      },
      (key) => {
        Object.assign(wanted.current, { [key]: confirmed.current[key] });
        setValues((v) => ({ ...v, [key]: confirmed.current[key] }));
        setNotes((n) => ({ ...n, [key]: 'failed' }));
      },
    );

  function choose<K extends Key>(key: K, value: PrivacySettings[K]) {
    Object.assign(wanted.current, { [key]: value });
    setValues((v) => ({ ...v, [key]: value }));
    setNotes((n) => ({ ...n, [key]: 'saving' }));
    (queue.current ??= createQueue()).push(key, value);
  }

  function select<K extends Key>(key: K, label: string, hint: string, options: [PrivacySettings[K] & string, string][]) {
    return (
      <div className="setting" key={key}>
        <label className="field">
          <span>{label}</span>
          <select
            value={values[key] as string}
            aria-describedby={`${key}-hint`}
            onChange={(e) => choose(key, e.target.value as PrivacySettings[K])}
          >
            {options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <p className="setting__hint" id={`${key}-hint`}>
          {hint}
        </p>
        <SaveNote state={notes[key]} />
      </div>
    );
  }

  const audiences: [Visibility, string][] = [
    ['public', 'Everyone'],
    ['connections', 'My connections'],
    ['private', 'Only me'],
  ];

  return (
    <>
      <div className="card-panel">
        <h3 className="settings__heading">Who can see what</h3>
        <p className="settings__note">
          A private profile closes every section, whatever the sections say. Film averages still include your ratings,
          anonymously.
        </p>
        {VISIBILITY.map(({ key, label, hint }) => select(key, label, hint, audiences))}
      </div>

      <div className="card-panel">
        <h3 className="settings__heading">Finding and contacting you</h3>
        <div className="setting">
          <Switch
            label="Show me in member search"
            hint="When off, you don’t come up in search or in other people’s lists of connections. Your profile link still works."
            checked={values.discoverable}
            onChange={(on) => choose('discoverable', on)}
          />
          <SaveNote state={notes.discoverable} />
        </div>
        {select('connectFrom', 'Who can send you connection requests', 'Requests you already have are not affected.', [
          ['everyone', 'Everyone'],
          ['mutuals', 'People who share a connection with me'],
          ['nobody', 'Nobody'],
        ])}
        {select(
          'inviteFrom',
          'Who can invite you to groups',
          'Only your connections are ever able to invite you. Choose Nobody to stop invitations altogether.',
          [
            ['connections', 'My connections'],
            ['nobody', 'Nobody'],
          ],
        )}
      </div>
    </>
  );
}
