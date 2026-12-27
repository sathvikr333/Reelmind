import { Link, useParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader/PageHeader';
import { AccountSettings } from '../components/Settings/AccountSettings';
import { NotificationSettings } from '../components/Settings/NotificationSettings';
import { PreferenceSettings } from '../components/Settings/PreferenceSettings';
import { PrivacySettingsPanel } from '../components/Settings/PrivacySettings';
import { useAuth } from '../context/authContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import '../components/Settings/Settings.css';

const SECTIONS = [
  { id: 'privacy', label: 'Privacy' },
  { id: 'account', label: 'Account & security' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'preferences', label: 'Preferences' },
] as const;

/* /settings/:section. Each section is a link, so it can be bookmarked and the back button works. */
export function SettingsPage() {
  const { section } = useParams();
  const { user, checking, reconnecting, openAuth } = useAuth();
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  useDocumentTitle(`${current.label} settings`);

  // Preferences work for guests (saved in this browser); the rest need an account.
  function content() {
    if (current.id === 'preferences') return <PreferenceSettings key={user?.id ?? 'guest'} />;
    if (!user) {
      if (checking || reconnecting) return <p className="settings__note">Checking your sign-in…</p>;
      return (
        <div className="card-panel">
          <p>Sign in to change these settings.</p>
          <div className="settings__row">
            <button type="button" className="btn btn--primary" onClick={() => openAuth('login')}>
              Log in
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => openAuth('signup')}>
              Sign up
            </button>
          </div>
        </div>
      );
    }
    // key: another account starts from a clean form.
    if (current.id === 'account') return <AccountSettings key={user.id} user={user} />;
    if (current.id === 'notifications') return <NotificationSettings key={user.id} />;
    return <PrivacySettingsPanel key={user.id} />;
  }

  return (
    <section className="page settings">
      <PageHeader eyebrow="Your account" title="Settings" />
      <div className="settings__layout">
        <nav className="settings__nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <Link key={s.id} to={`/settings/${s.id}`} aria-current={s.id === current.id ? 'page' : undefined}>
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="settings__body">
          <h2 className="settings__title">{current.label}</h2>
          {content()}
        </div>
      </div>
    </section>
  );
}
