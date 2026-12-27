import { Suspense, useEffect, useRef, useState } from 'react';
import { useLocation, useOutlet } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ErrorBoundary } from '../ErrorBoundary/ErrorBoundary';
import { Sidebar } from '../Sidebar/Sidebar';
import { Topbar } from '../Topbar/Topbar';
import './AppShell.css';

/** Tabs inside Settings and Groups are URLs too, but the same page: no
    page transition between them. */
function pageOf(path: string): string {
  const same = /^\/(?:settings|groups\/\d+)/.exec(path) ?? /^\/groups(?=$|\/(?:discover|invitations)$)/.exec(path);
  return same ? same[0] : path;
}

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
  const mainRef = useRef<HTMLElement>(null);
  const page = pageOf(location.pathname);

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  function showNewPage() {
    window.scrollTo(0, 0);
    // The pressed link or button may have left with the old page: carry on
    // from the new one instead of the top of the document.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
    });
  }

  return (
    <div className={`shell${collapsed ? ' is-collapsed' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />

      <main id="main" ref={mainRef} tabIndex={-1} className="shell__main">
        <Topbar />

        {/* A thin projector-light sweep across the top on every route change. */}
        <motion.span
          key={`sweep-${page}`}
          className="shell__sweep"
          initial={{ scaleX: 0, opacity: 1 }}
          animate={{ scaleX: 1, opacity: 0 }}
          transition={{ duration: 0.9, ease: [0.65, 0, 0.35, 1] }}
          aria-hidden="true"
        />

        {/* mode="wait": the old page fades out before the new one comes in. */}
        <AnimatePresence mode="wait" onExitComplete={showNewPage}>
          <motion.div
            key={page}
            className="shell__page"
            initial={{ opacity: 0, y: 18, filter: 'blur(8px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -10, filter: 'blur(8px)' }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          >
            {/* key: a crash on one page is forgotten on the next. */}
            <ErrorBoundary key={page}>
              {/* Shown while a page's code is downloading. */}
              <Suspense fallback={<section className="page" aria-busy="true" />}>{outlet}</Suspense>
            </ErrorBoundary>
          </motion.div>
        </AnimatePresence>
      </main>

      <div className="grain" aria-hidden="true" />
    </div>
  );
}
