import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Icon } from '../Icon';
import './Modal.css';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** Read out by screen readers when the dialog opens. */
  label: string;
  /** "narrow" is for forms; the default suits video. */
  size?: 'wide' | 'narrow';
  children: ReactNode;
}

/*
  A reusable dialog. createPortal renders it at the end of <body>, outside
  the page layout, so no parent's overflow or transform can clip it.
  Closes on Escape, on the X button, or by clicking the dark backdrop.
*/
export function Modal({ open, onClose, label, size = 'wide', children }: ModalProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Keep the latest onClose without re-running the effect on every render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };

    document.addEventListener('keydown', onKeyDown);
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = '';
      previouslyFocused?.focus();
    };
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label={label}
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3 }}
        >
          <motion.div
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
