import { usePreferences } from '../../context/preferencesContext';
import type { Preferences } from '../../types/settings';
import { ErrorState } from '../ErrorState/ErrorState';
import { Switch } from '../Switch/Switch';
import { SaveNote } from './SaveNote';
import { usePreferenceSaver } from './usePreferenceSaver';

type Key = Extract<keyof Preferences, `notify${string}`>;

const KINDS: { key: Key; label: string; hint: string }[] = [
  { key: 'notifyConnectionRequest', label: 'Connection requests', hint: 'Someone asks to connect with you.' },
  { key: 'notifyConnectionAccepted', label: 'Accepted requests', hint: 'Someone accepts your request.' },
  { key: 'notifyGroupInvite', label: 'Group invitations', hint: 'You are invited to a group.' },
  { key: 'notifyGroupRecommendation', label: 'Group recommendations', hint: 'A film is recommended in your group.' },
  { key: 'notifyGroupActivity', label: 'Group watchlists', hint: 'A film is added to a group’s shared watchlist.' },
];

export function NotificationSettings() {
  const { status, retry } = usePreferences();
  const { shown, notes, choose } = usePreferenceSaver();

  if (status === 'loading') return <p className="settings__note">Loading your settings…</p>;
  if (status === 'error') return <ErrorState message="Couldn’t load your settings." onRetry={retry} />;

  return (
    <div className="card-panel">
      <p className="settings__note">These are notifications inside ReelMind (the bell). No email or push messages.</p>
      {KINDS.map(({ key, label, hint }) => (
        <div className="setting" key={key}>
          <Switch label={label} hint={hint} checked={shown[key]} onChange={(on) => choose(key, on)} />
          <SaveNote state={notes[key]} />
        </div>
      ))}
    </div>
  );
}
