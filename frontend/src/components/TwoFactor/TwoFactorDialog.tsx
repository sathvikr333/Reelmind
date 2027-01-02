import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../Modal/Modal';
import { RecoveryCodes } from './RecoveryCodes';

interface TwoFactorDialogProps {
  open: boolean;
  title: string;
  /** New codes to save: they take the place of the children. */
  codes: string[] | null;
  onClose: () => void;
  children: ReactNode;
}

/* One dialog for every step. While it shows recovery codes it doesn't close
   before they are saved: they can't be shown again, and Escape or a click
   next to the dialog is easily done by accident. */
export function TwoFactorDialog({ open, title, codes, onClose, children }: TwoFactorDialogProps) {
  const [saved, setSaved] = useState(false);
  const [reminded, setReminded] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  // What had the focus is gone when the codes appear.
  useEffect(() => {
    if (codes) heading.current?.focus();
  }, [codes]);

  // Back, a reload and closing the tab would lose the codes too. For Back, an
  // extra history entry of this same page takes the step instead of us.
  const unsaved = codes !== null && !saved;
  useEffect(() => {
    if (!unsaved) return;
    const stay = () => window.history.pushState(window.history.state, '', window.location.href);
    const onBack = () => {
      stay();
      setReminded((n) => n + 1);
    };
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault(); // the browser asks
    stay();
    window.addEventListener('popstate', onBack);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('popstate', onBack);
      window.removeEventListener('beforeunload', onLeave);
    };
  }, [unsaved]);

  function close() {
    if (unsaved) {
      setReminded((n) => n + 1);
      return;
    }
    setSaved(false);
    setReminded(0);
    onClose();
  }

  return (
    <Modal open={open} onClose={close} label={title} size="narrow">
      <div className="two-factor two-factor__dialog">
        <h2 className="two-factor__title" ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {codes ? (
          <RecoveryCodes codes={codes} saved={saved} onSaved={setSaved} reminded={reminded} onDone={close} />
        ) : (
          children
        )}
      </div>
    </Modal>
  );
}
