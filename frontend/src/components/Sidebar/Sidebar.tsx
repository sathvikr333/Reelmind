import { Link, NavLink } from 'react-router-dom';
import { motion } from 'motion/react';
import { useWatchlist } from '../../context/watchlistContext';
import { Icon, type IconName } from '../Icon';
import { Logo } from '../Logo/Logo';
import './Sidebar.css';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Phones show five tabs; the rest is in the account menu. */
  wideOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Home', icon: 'home' },
  { to: '/watchlist', label: 'Watchlist', icon: 'bookmark' },
  { to: '/groups', label: 'Groups', icon: 'film' },
  { to: '/connections', label: 'Connections', icon: 'users', wideOnly: true },
  { to: '/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/profile', label: 'Profile', icon: 'user' },
  { to: '/settings', label: 'Settings', icon: 'settings', wideOnly: true },
];

/*
  Props: the sidebar does not own the collapsed state. Its parent (AppShell)
  owns it, because the main content's margin also depends on it.
  The sidebar just shows the state and asks the parent to change it (onToggle).
*/
interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
  const { ids } = useWatchlist();

  return (
    <aside className={`sidebar${collapsed ? ' is-collapsed' : ''}`}>
      <Link to="/" className="sidebar__brand" aria-label="ReelMind home">
        <Logo compact={collapsed} />
      </Link>

      <nav className="sidebar__nav" aria-label="Main">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) => `sidebar__link${isActive ? ' is-active' : ''}${item.wideOnly ? ' sidebar__link--wide' : ''}`}
            title={collapsed ? item.label : undefined}
          >
            {({ isActive }) => (
              <>
                {/* layoutId makes this one highlight glide between links
                    instead of disappearing and reappearing. */}
                {isActive && (
                  <motion.span
                    layoutId="sidebar-active"
                    className="sidebar__active"
                    transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                  />
                )}
                <Icon name={item.icon} className="sidebar__icon" />
                <span className="sidebar__label">{item.label}</span>
                {item.to === '/watchlist' && ids.length > 0 && (
                  <span className="sidebar__count">
                    {ids.length}
                    <span className="visually-hidden"> saved</span>
                  </span>
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar__foot">
        <p className="sidebar__tagline">
          A film diary
          <br />
          for the obsessed.
        </p>
        <button
          type="button"
          className="sidebar__toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <Icon name="panel" className="sidebar__icon" />
          <span className="sidebar__label">Collapse</span>
        </button>
      </div>
    </aside>
  );
}
