import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Icon } from '../Icon';
import './Modal.css';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** Read out by screen readers when the dialog opens. */
  label: string;
  /** id of the text to read out as well, e.g. what a confirmation will do. */
  describedBy?: string;
  /** "narrow" is for forms; the default suits video. */
  size?: 'wide' | 'narrow';
  children: ReactNode;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, iframe, [tabindex]';

const focusable = (box: Element | null) =>
  [...(box?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled'),
  );

/** Wrap Tab from the last control to the first, and Shift+Tab the other way.
    Messages on screen (components/Toast) come after the last control. */
function keepFocusInside(panel: HTMLElement | null, event: KeyboardEvent) {
  if (!panel) return;
  const own = focusable(panel);
  const messages = focusable(document.querySelector('.toasts'));
  const active = document.activeElement as HTMLElement;
  const inMessages = messages.includes(active);
  if (messages.length && (inMessages || active === (event.shiftKey ? own[0] : own[own.length - 1]))) {
    const items = [...own, ...messages];
    const next = items.indexOf(active) + (event.shiftKey ? -1 : 1);
    event.preventDefault();
    items[(next + items.length) % items.length].focus();
    return;
  }
  const first = own[0];
  const last = own[own.length - 1];
  const outside = !panel.contains(document.activeElement);
  if (event.shiftKey ? outside || document.activeElement === first : outside || document.activeElement === last) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

/*
  A reusable dialog. createPortal renders it at the end of <body>, outside
  the page layout, so no parent's overflow or transform can clip it.
  Closes on Escape, on the X button, or by clicking the dark backdrop.
  Tab stays inside while open, and closing puts focus back on the opener.
*/
export function Modal({ open, onClose, label, describedBy, size = 'wide', children }: ModalProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the effect on every render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const openerRef = useRef<HTMLElement | null>(null);

  // A LAYOUT effect runs before any child's useEffect, so the opener is
  // remembered before a form inside the dialog takes focus.
  useLayoutEffect(() => {
    if (!open) return;

    openerRef.current = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
      if (event.key === 'Tab') keepFocusInside(panelRef.current, event);
    };

    document.addEventListener('keydown', onKeyDown);
    document.body.style.overflow = 'hidden';
    document.body.dataset.dialogOpen = ''; // moves messages out of its way (Toast.css)

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = '';
      delete document.body.dataset.dialogOpen;
    };
  }, [open]);

  // Runs after the children's effects: focus Close if none of them asked for
  // focus. The way back happens here too: React puts focus back where it was
  // while it updates the page, which would undo a focus() made any earlier.
  useEffect(() => {
    if (!open) return;
    if (!panelRef.current?.contains(document.activeElement)) closeButtonRef.current?.focus();
    return () => openerRef.current?.focus();
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label={label}
          aria-describedby={describedBy}
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3 }}
        >
          <motion.div
            ref={panelRef}
            className={`modal__panel modal__panel--${size}`}
            onClick={(event) => event.stopPropagation()}
            initial={{ opacity: 0, y: 60, rotateX: 14, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, rotateX: 0, scale: 1 }}
            exit={{ opacity: 0, y: 30, rotateX: 8, scale: 0.97 }}
            transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          >
            <button ref={closeButtonRef} type="button" className="modal__close" onClick={onClose} aria-label="Close">
              <Icon name="close" />
            </button>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
