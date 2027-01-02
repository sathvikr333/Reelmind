import { Suspense, useEffect, useRef, useState } from 'react';
import { useLocation, useOutlet } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
import { ErrorBoundary } from '../ErrorBoundary/ErrorBoundary';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Sidebar } from '../Sidebar/Sidebar';
import { TabBar } from '../Sidebar/TabBar';
import { Topbar } from '../Topbar/Topbar';
import './AppShell.css';
import { storage } from '../../utils/storage';

const EASE = [0.16, 1, 0.3, 1] as const;

/** Tabs inside Settings and Groups are URLs too, but the same page: no
    page transition between them. */
function pageOf(path: string): string {
  const same = /^\/(?:settings|groups\/\d+)/.exec(path) ?? /^\/groups(?=$|\/(?:discover|invitations)$)/.exec(path);
  return same ? same[0] : path;
}

/*
  The layout every page sits in: sidebar + main area + film grain.
  React Router renders the current page where useOutlet() puts it.

  Whether the sidebar is open lives here (not in Sidebar), because the header
  has the phone's menu button, and an open menu makes the page behind it
  unreachable (`inert`: no clicks, no Tab, silent for screen readers).
*/
export function AppShell() {
  const isPhone = useMediaQuery('(max-width: 820px)');
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // Turning a tablet switches between the two shapes: start closed.
  const [wasPhone, setWasPhone] = useState(isPhone);
  if (isPhone !== wasPhone) {
    setWasPhone(isPhone);
    setOpen(false);
  }
  const menuOpen = isPhone && open;
  const location = useLocation();
  const outlet = useOutlet();
  const mainRef = useRef<HTMLElement>(null);
  const page = pageOf(location.pathname);
  const reduceMotion = useReducedMotionConfig();
  // The page you arrive on is simply there; only going to another one moves.
  const [arrivedAt, setArrivedAt] = useState<string | null>(page);
  if (arrivedAt !== null && arrivedAt !== page) setArrivedAt(null);

  // An older version remembered a collapsed sidebar; nothing reads that now.
  useEffect(() => storage.remove('reelmind.sidebarCollapsed'), []);

  function showNewPage() {
    window.scrollTo(0, 0);
    // The pressed link or button may have left with the old page: carry on
    // from the new one instead of the top of the document.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
    });
  }

  return (
    <div className="shell">
      <a className="skip-link" href="#main" inert={menuOpen}>
        Skip to content
      </a>

      <Sidebar open={open} setOpen={setOpen} asDrawer={isPhone} openerRef={menuButtonRef} onUnread={setUnread} />

      <div className="shell__content" inert={menuOpen}>
        <Topbar
          menu={isPhone ? { ref: menuButtonRef, open, unread, onOpen: () => setOpen(true) } : undefined}
        />
        <main id="main" ref={mainRef} tabIndex={-1} className="shell__main">

        {/* A thin projector-light sweep across the top on every route change. */}
        {!reduceMotion && (
          <motion.span
            key={`sweep-${page}`}
            className="shell__sweep"
            initial={{ scaleX: 0, opacity: 1 }}
            animate={{ scaleX: 1, opacity: 0 }}
            transition={{ duration: 0.9, ease: [0.65, 0, 0.35, 1] }}
            aria-hidden="true"
          />
        )}

        {/* mode="wait": the old page leaves before the new one comes in. Short,
            because every click waits for it, and without a blur, which is slow
            to draw at the size of a page. */}
        <AnimatePresence mode="wait" onExitComplete={showNewPage}>
          <motion.div
            key={page}
            className="shell__page"
            initial={reduceMotion || arrivedAt !== null ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? undefined : { opacity: 0, transition: { duration: 0.12, ease: 'easeIn' } }}
            transition={{ duration: reduceMotion ? 0 : 0.25, ease: EASE }}
          >
            {/* key: a crash on one page is forgotten on the next. */}
            <ErrorBoundary key={page}>
              {/* Shown while a page's code is downloading. A film page starts
                  with a dark picture: don't flash paper first. */}
              <Suspense
                fallback={
                  page.startsWith('/movie/') ? (
                    <section className="shell__screen on-image on-image--top" aria-busy="true" />
                  ) : (
                    <section className="page" aria-busy="true" />
                  )
                }
              >{outlet}</Suspense>
            </ErrorBoundary>
          </motion.div>
        </AnimatePresence>
        </main>
      </div>
      {isPhone && <TabBar inert={menuOpen} />}

      <div className="grain" aria-hidden="true" />
    </div>
  );
}
