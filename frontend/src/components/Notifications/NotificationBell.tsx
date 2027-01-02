import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { getNotifications, markNotificationsRead, type NotificationPage } from '../../api/notifications';
import { useAuth } from '../../context/authContext';
import { useDismiss } from '../../hooks/useDismiss';
import { Avatar } from '../Avatar/Avatar';
import { ErrorState } from '../ErrorState/ErrorState';
import { Icon } from '../Icon';
import { ShowMore } from '../ShowMore/ShowMore';
import { describe } from './describe';
import './Notifications.css';

/* Loaded on sign-in and when you come back to the tab. There is deliberately
   no timer: polling would keep the free database awake all day. */
const STALE_AFTER_MS = 2 * 60 * 1000;

interface NotificationBellProps {
  /** The panel opened or closed (the sidebar stays wide while it is open). */
  onOpenChange?: (open: boolean) => void;
  /** How many are unread, for the dot on the phone's menu button. */
  onUnread?: (count: number) => void;
  /** A notification was opened. */
  onNavigate?: () => void;
}

export function NotificationBell(props: NotificationBellProps) {
  const { user } = useAuth();
  // Keyed, so another account starts with an empty list.
  return user ? <Bell key={user.id} {...props} /> : null;
}

function Bell({ onOpenChange, onUnread, onNavigate }: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NotificationPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState({ loading: false, failed: false });
  // Ids that were unread when this opening began: they keep the unread look.
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef(false);
  const loadedAt = useRef(0);
  const request = useRef(0); // only the newest load may answer

  /** Seen: tell the server, and clear the badge at once. */
  const markSeen = useCallback((page: NotificationPage) => {
    if (page.unread === 0 || page.items.length === 0) return;
    const unreadIds = page.items.filter((n) => !n.read).map((n) => n.id);
    setFresh((previous) => new Set([...previous, ...unreadIds]));
    setData((now) => now && { ...now, unread: 0, items: now.items.map((n) => ({ ...n, read: true })) });
    markNotificationsRead(page.items[0].id).catch(() => {
      // Not saved: put the badge back; the next opening tries again.
      setData(
        (now) => now && { ...now, unread: page.unread, items: now.items.map((n) => ({ ...n, read: !unreadIds.includes(n.id) && n.read })) },
      );
    });
  }, []);

  const load = useCallback(() => {
    const mine = ++request.current;
    loadedAt.current = Date.now();
    getNotifications().then(
      (page) => {
        if (mine !== request.current) return;
        setFailed(false);
        setData(page);
        if (openRef.current) markSeen(page);
      },
      () => {
        if (mine === request.current) setFailed(true);
      },
    );
  }, [markSeen]);

  useEffect(() => {
    load();
    function onVisible() {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > STALE_AFTER_MS) load();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  const close = useCallback(() => {
    // Focus goes back to the bell if it was inside the panel.
    if (rootRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    openRef.current = false;
    setOpen(false);
    setFresh(new Set());
  }, []);
  useDismiss(rootRef, open, close);

  // Signing out unmounts the bell: report "closed" and "none" then too.
  useEffect(() => {
    onOpenChange?.(open);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  const unread = data?.unread ?? 0;
  useEffect(() => {
    onUnread?.(unread);
    return () => onUnread?.(0);
  }, [unread, onUnread]);

  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);

  function toggle() {
    if (open) {
      close();
      return;
    }
    openRef.current = true;
    setOpen(true);
    if (data) markSeen(data);
  }

  async function loadMore() {
    if (!data?.nextCursor || more.loading) return;
    const mine = request.current;
    setMore({ loading: true, failed: false });
    try {
      const page = await getNotifications(data.nextCursor);
      if (mine === request.current) {
        setData((now) => now && { ...now, items: [...now.items, ...page.items], nextCursor: page.nextCursor });
      }
      setMore({ loading: false, failed: false });
    } catch {
      setMore({ loading: false, failed: true });
    }
  }

  function openOne() {
    close();
    onNavigate?.();
  }

  function retry() {
    setFailed(false);
    load();
  }

  const label = unread > 0 ? `Notifications, ${unread} unread` : 'Notifications';

  return (
    <div className="notifications-anchor" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="sidebar__link"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        onClick={toggle}
      >
        <Icon name="bell" className="sidebar__icon" />
        <span className="sidebar__label">Notifications</span>
        {unread > 0 && (
          <span className="sidebar__count" aria-hidden="true">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="popover notifications"
            role="dialog"
            aria-label="Notifications"
            initial={{ opacity: 0, x: -10, scale: 0.98 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -6, scale: 0.98 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="notifications__head">
              <h2 ref={titleRef} tabIndex={-1} className="popover__title">
                Notifications
              </h2>
              <button type="button" className="notifications__close" aria-label="Close notifications" onClick={close}>
                <Icon name="close" />
              </button>
            </div>
            {!data && !failed && (
              <p className="notifications__note" role="status">
                Loading…
              </p>
            )}
            {!data && failed && <ErrorState message="Could not load notifications." onRetry={retry} />}
            {data && failed && (
              <p className="notifications__note" role="alert">
                Couldn’t check for new ones. <button type="button" className="notifications__retry" onClick={retry}>Try again</button>
              </p>
            )}
            {data && data.items.length === 0 && <p className="notifications__note">Nothing new yet.</p>}
            {data && data.items.length > 0 && (
              <>
                <ul className="notifications__list">
                  {data.items.map((n) => {
                    const isNew = !n.read || fresh.has(n.id);
                    const { text, to } = describe(n);
                    const actor = n.actor.displayName || n.actor.username;
                    return (
                      <li key={n.id}>
                        <Link to={to} className={`notification${isNew ? ' is-unread' : ''}`} onClick={openOne}>
                          <Avatar name={actor} src={n.actor.avatarUrl} size={36} />
                          <span>
                            {isNew && <strong className="notification__new">New </strong>}
                            {text}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                <ShowMore paged={{ next: data.nextCursor, ...more, loadMore }} />
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
