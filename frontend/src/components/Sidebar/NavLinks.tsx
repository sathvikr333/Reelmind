import { NavLink } from 'react-router-dom';
import { motion } from 'motion/react';
import { useFeatures } from '../../context/featuresContext';
import { useWatchlist } from '../../context/watchlistContext';
import { Icon } from '../Icon';
import type { NavItem } from './navItems';

interface NavLinksProps {
  items: NavItem[];
  /** Two lists can be on the page at once; each needs its own highlight. */
  highlightId: string;
  onNavigate?: () => void;
}

/* The links of the sidebar and of the phone's tab bar. The labels stay in
   the page when the sidebar is narrow, so a screen reader always has them. */
export function NavLinks({ items, highlightId, onNavigate }: NavLinksProps) {
  const { ids } = useWatchlist();
  const { features } = useFeatures();
  const shown = items.filter((item) => item.to !== '/groups' || features.groups);

  return shown.map((item) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.to === '/'}
      className={({ isActive }) => `sidebar__link${isActive ? ' is-active' : ''}`}
      onClick={onNavigate}
    >
      {({ isActive }) => (
        <>
          {/* layoutId makes this one highlight glide between links instead of
              disappearing and reappearing. layoutDependency: only when the
              page changes, not while the sidebar is changing its width. */}
          {isActive && (
            <motion.span
              layoutId={highlightId}
              layoutDependency={item.to}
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
  ));
}
