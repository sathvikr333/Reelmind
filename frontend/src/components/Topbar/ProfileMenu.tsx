import { useCallback, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useAuth } from '../../context/authContext';
import { useWatchlist } from '../../context/watchlistContext';
import { useDismiss } from '../../hooks/useDismiss';
import { Avatar } from '../Avatar/Avatar';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { Icon, type IconName } from '../Icon';

const ITEMS: { to: string; label: string; icon: IconName }[] = [
  { to: '/profile', label: 'Profile', icon: 'user' },
  { to: '/connections', label: 'Connections', icon: 'users' },
  { to: '/groups', label: 'Groups', icon: 'film' },
  { to: '/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/watchlist', label: 'Watchlist', icon: 'bookmark' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

/* The round avatar button in the header and the menu it opens. */
export function ProfileMenu() {
  const { ids } = useWatchlist();
  const { user, reconnecting, openAuth, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  /** Close the menu and open a dialog instead. */
  function swapFor(openDialog: () => void) {
    close();
    // The menu item is about to disappear: the dialog returns focus here.
    buttonRef.current?.focus();
    openDialog();
  }

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="topbar__avatar"
        aria-expanded={open}
        aria-label="Account menu"
        onClick={() => setOpen((o) => !o)}
      >
        {user ? <Avatar name={user.name} src={user.avatarUrl} size="100%" className="topbar__initials" /> : <Icon name="user" />}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="popover popover--menu"
            initial={{ opacity: 0, y: -10, scale: 0.97, rotateX: -6 }}
            animate={{ opacity: 1, y: 0, scale: 1, rotateX: 0 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          >
            {user ? (
              <NavLink to={`/u/${user.name}`} className="popover__who" onClick={close}>
                <strong>{user.displayName || user.name}</strong>
                <small>{user.email}</small>
                <small className="popover__who-link">Your public profile &amp; diary</small>
              </NavLink>
            ) : reconnecting ? (
              <p className="popover__who">Reconnecting to your account…</p>
            ) : (
              <div className="popover__auth">
                <button type="button" className="btn btn--primary" onClick={() => swapFor(() => openAuth('login'))}>
                  Log in
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => swapFor(() => openAuth('signup'))}>
                  Sign up
                </button>
              </div>
            )}
            {ITEMS.map((item) => (
              <NavLink key={item.to} to={item.to} className="menu-link" onClick={close}>
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {item.to === '/watchlist' && ids.length > 0 && <span className="menu-link__count">{ids.length}</span>}
              </NavLink>
            ))}
            {user && (
              <button
                type="button"
                className="menu-link menu-link--button"
                onClick={() => swapFor(() => setLeaving(true))}
              >
                <Icon name="close" />
                <span>Sign out</span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      <ConfirmDialog
        open={leaving}
        title="Do you really want to sign out?"
        confirmLabel="Sign out"
        onClose={() => setLeaving(false)}
        onConfirm={async () => signOut()}
      >
        <p>You’ll need your email and password to sign in again.</p>
      </ConfirmDialog>
    </div>
  );
}
