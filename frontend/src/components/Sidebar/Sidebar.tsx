import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/authContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { LazyConfirmDialog } from '../ConfirmDialog/LazyConfirmDialog';
import { Icon } from '../Icon';
import { Logo } from '../Logo/Logo';
import { NotificationBell } from '../Notifications/NotificationBell';
import { AccountLinks } from './AccountLinks';
import { NAV_ITEMS } from './navItems';
import { NavLinks } from './NavLinks';
import { ThemeToggle } from './ThemeToggle';
import { useRail } from './useRail';
import './Sidebar.css';

interface SidebarProps {
  open: boolean;
  /** Must keep its identity between renders (a useState setter does). */
  setOpen: (open: boolean) => void;
  /** Phones: a menu that slides in, instead of a strip that is always there. */
  asDrawer: boolean;
  /** The button that opens the drawer; focus goes back to it. */
  openerRef: RefObject<HTMLButtonElement | null>;
  onUnread: (count: number) => void;
}

/*
  One sidebar, two shapes:
  - wide screens: a strip of icons that widens OVER the page (hover, keyboard
    focus, or a tap on its button). The page never moves.
  - phones: off screen until the header's menu button opens it, as a dialog.
  The state lives in AppShell, because the header and the page need it too.
*/
export function Sidebar({ open, setOpen, asDrawer, openerRef, onUnread }: SidebarProps) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const canHover = useMediaQuery('(hover: hover) and (pointer: fine)');
  const { signOut } = useAuth();
  const [bellOpen, setBellOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const rail = useRail({ ref, enabled: !asDrawer, open, setOpen, held: bellOpen });

  const drawerOpen = asDrawer && open;
  useEffect(() => {
    if (!drawerOpen) return;
    const opener = openerRef.current;
    closeRef.current?.focus();
    document.body.style.overflow = 'hidden'; // the page behind must not scroll
    return () => {
      document.body.style.overflow = '';
      // Runs after React has made the page behind reachable again (`inert`).
      opener?.focus({ preventScroll: true });
    };
  }, [drawerOpen, openerRef]);

  useEffect(() => {
    if (!drawerOpen || bellOpen) return; // with the bell open, Escape closes that first
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, bellOpen, setOpen]);

  const close = () => setOpen(false);
  // A mouse is still over the sidebar after a click; a finger is done with it.
  const onNavigate = () => {
    if (asDrawer || !canHover) close();
  };

  return (
    <>
      {asDrawer && <div className={`sidebar-scrim${open ? ' is-open' : ''}`} onClick={close} aria-hidden="true" />}
      <aside
        ref={ref}
        id="sidebar"
        className={`sidebar${open ? ' is-open' : ''}${asDrawer ? ' sidebar--drawer' : ''}`}
        inert={asDrawer && !open}
        aria-label="Sidebar"
        {...(asDrawer ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Menu' } : undefined)}
        {...rail}
      >
        <div className="sidebar__top">
          <Link to="/" className="sidebar__brand" aria-label="ReelMind home" onClick={onNavigate}>
            <Logo compact={!open && !asDrawer} />
          </Link>
          {asDrawer && (
            <button ref={closeRef} type="button" className="sidebar__close" aria-label="Close menu" onClick={close}>
              <Icon name="close" />
            </button>
          )}
        </div>

        <nav className="sidebar__nav" aria-label={asDrawer ? 'All pages' : 'Main'}>
          <NavLinks items={NAV_ITEMS} highlightId="sidebar-active" onNavigate={onNavigate} />
        </nav>

        <div className="sidebar__foot">
          <NotificationBell onOpenChange={setBellOpen} onUnread={onUnread} onNavigate={onNavigate} />
          <ThemeToggle />
          <AccountLinks onSignOut={() => setLeaving(true)} onNavigate={onNavigate} onLeave={asDrawer ? close : undefined} />
          {/* Tablets: no mouse to hover with, so a button does it. */}
          {!asDrawer && !canHover && (
            <button
              type="button"
              className="sidebar__link sidebar__toggle"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              aria-controls="sidebar"
            >
              <Icon name="panel" className="sidebar__icon" />
              <span className="sidebar__label">{open ? 'Collapse' : 'Expand'}</span>
            </button>
          )}
        </div>
      </aside>

      {/* Outside <aside>: React passes events from a dialog to the component
          that contains it, so the mouse would never seem to leave the sidebar. */}
      <LazyConfirmDialog
        open={leaving}
        title="Do you really want to sign out?"
        confirmLabel="Sign out"
        onClose={() => setLeaving(false)}
        onConfirm={async () => signOut()}
      >
        <p>You’ll need your email and password to sign in again.</p>
      </LazyConfirmDialog>
    </>
  );
}
