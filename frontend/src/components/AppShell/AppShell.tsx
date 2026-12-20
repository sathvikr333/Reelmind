import { useEffect, useState } from 'react';
import { Link, useLocation, useOutlet } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Sidebar } from '../Sidebar/Sidebar';
import { Logo } from '../Logo/Logo';
import './AppShell.css';

const COLLAPSED_KEY = 'reelmind.sidebarCollapsed';

/*
  The layout every page sits in: sidebar + main area + film grain.
  React Router renders the current page where useOutlet() puts it.

  State lives here (not in Sidebar) because two things depend on it:
  the sidebar's width and the main area's left margin.
*/
export function AppShell() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1');
  const location = useLocation();
  const outlet = useOutlet();

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  return (
    <div className={`shell${collapsed ? ' is-collapsed' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />

      <Link to="/" className="shell__mobile-brand" aria-label="ReelMind home">
        <Logo />
      </Link>

      <main id="main" className="shell__main">
        {/* A thin projector-light sweep across the top on every route change. */}
        <motion.span
          key={`sweep-${location.pathname}`}
          className="shell__sweep"
          initial={{ scaleX: 0, opacity: 1 }}
          animate={{ scaleX: 1, opacity: 0 }}
          transition={{ duration: 0.9, ease: [0.65, 0, 0.35, 1] }}
          aria-hidden="true"
        />

        {/* mode="wait": the old page fades out before the new one comes in. */}
        <AnimatePresence mode="wait" onExitComplete={() => window.scrollTo(0, 0)}>
          <motion.div
            key={location.pathname}
            className="shell__page"
            initial={{ opacity: 0, y: 18, filter: 'blur(8px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -10, filter: 'blur(8px)' }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          >
            {outlet}
          </motion.div>
        </AnimatePresence>
      </main>

      <div className="grain" aria-hidden="true" />
    </div>
  );
}
