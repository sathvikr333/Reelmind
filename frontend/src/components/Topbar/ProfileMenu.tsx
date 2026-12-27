import { useCallback, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useAuth } from '../../context/authContext';
import { useWatchlist } from '../../context/watchlistContext';
import { useDismiss } from '../../hooks/useDismiss';
import { Icon, type IconName } from '../Icon';

const ITEMS: { to: string; label: string; icon: IconName }[] = [
  { to: '/profile', label: 'Profile', icon: 'user' },
  { to: '/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/watchlist', label: 'Watchlist', icon: 'bookmark' },
];

/* The round avatar button in the header and the menu it opens. */
export function ProfileMenu() {
  const { ids } = useWatchlist();
  const { user, openAuth, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  function startAuth(mode: 'login' | 'signup') {
    close();
    openAuth(mode);
  }

  const initials = user ? user.name.slice(0, 2).toUpperCase() : '';

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button
        type="button"
        className="topbar__avatar"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Account menu"
        onClick={() => setOpen((o) => !o)}
      >
        {user ? <span className="topbar__initials">{initials}</span> : <Icon name="user" />}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="popover popover--menu"
            role="menu"
            initial={{ opacity: 0, y: -10, scale: 0.97, rotateX: -6 }}
            animate={{ opacity: 1, y: 0, scale: 1, rotateX: 0 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          >
            {user ? (
              <NavLink to={`/u/${user.name}`} className="popover__who" role="menuitem" onClick={close}>
                <strong>{user.name}</strong>
                <small>{user.email}</small>
                <small className="popover__who-link">Your public profile &amp; diary</small>
              </NavLink>
            ) : (
              <div className="popover__auth">
                <button type="button" className="btn btn--primary" onClick={() => startAuth('login')}>
                  Log in
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => startAuth('signup')}>
                  Sign up
                </button>
              </div>
            )}
            {ITEMS.map((item) => (
              <NavLink key={item.to} to={item.to} role="menuitem" className="menu-link" onClick={close}>
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {item.to === '/watchlist' && ids.length > 0 && <span className="menu-link__count">{ids.length}</span>}
              </NavLink>
            ))}
            {user && (
              <button
                type="button"
                className="menu-link menu-link--button"
                role="menuitem"
                onClick={() => {
                  signOut();
                  close();
                }}
              >
                <Icon name="close" />
                <span>Sign out</span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
