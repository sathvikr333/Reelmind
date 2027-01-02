import { flushSync } from 'react-dom';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../context/authContext';
import { Avatar } from '../Avatar/Avatar';
import { Icon } from '../Icon';

interface AccountLinksProps {
  /** Opens the "really sign out?" question. */
  onSignOut: () => void;
  onNavigate: () => void;
  /** On a phone: close the menu, because a dialog is about to open. */
  onLeave?: () => void;
}

/* Who is signed in, and the way in or out. */
export function AccountLinks({ onSignOut, onNavigate, onLeave }: AccountLinksProps) {
  const { user, reconnecting, openAuth } = useAuth();

  /** Close the menu, THEN open a dialog. A dialog gives the focus back to
      whatever had it, so the menu must be gone (and the focus on the button
      that opens it) before that. flushSync makes React finish it now. */
  function swapFor(openDialog: () => void) {
    if (onLeave) flushSync(onLeave);
    openDialog();
  }

  return (
    <>
      {user && (
        <NavLink to={`/u/${user.name}`} className="sidebar__link sidebar__who" onClick={onNavigate}>
          <Avatar name={user.name} src={user.avatarUrl} size={30} className="sidebar__avatar" eager />
          <span className="sidebar__label">
            <strong>{user.displayName || user.name}</strong>
            <small>Your public profile</small>
          </span>
        </NavLink>
      )}
      {!user && reconnecting ? (
        <p className="sidebar__link sidebar__who" role="status">
          <Icon name="user" className="sidebar__icon" />
          <span className="sidebar__label">Reconnecting…</span>
        </p>
      ) : (
        // One button for both: after signing out it is still there, so the
        // keyboard focus has somewhere to return to.
        <button
          type="button"
          className="sidebar__link"
          onClick={() => swapFor(user ? onSignOut : () => openAuth('login'))}
        >
          <Icon name={user ? 'sign-out' : 'user'} className="sidebar__icon" />
          <span className="sidebar__label">{user ? 'Sign out' : 'Log in or sign up'}</span>
        </button>
      )}
    </>
  );
}
