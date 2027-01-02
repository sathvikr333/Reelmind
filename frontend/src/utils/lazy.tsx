import { lazy, useEffect, useState, type ComponentType } from 'react';
import { useToast } from '../context/toastContext';
import { fetchAhead, handleStaleChunk } from './staleChunks';

/*
  Pages and dialogs whose code is downloaded when it is first needed.
  `preload()` downloads it early (a pointer over a link, a quiet moment). A
  preload that fails is not a problem: opening the page simply tries again.
*/
type Load<P> = () => Promise<ComponentType<P>>;

function remember<P>(load: Load<P>) {
  const code: { ready: ComponentType<P> | null; get: Load<P>; preload: () => Promise<void> } = {
    ready: null,
    get: async () => (code.ready ??= await load()),
    preload: () => (code.ready ? Promise.resolve() : fetchAhead(code.get)),
  };
  return code;
}

/** A page. While it downloads, the nearest <Suspense> shows its fallback. */
export function lazyPage<P extends object = object>(load: Load<P>) {
  const code = remember(load);
  const Waiting = lazy(async () => {
    try {
      return { default: await code.get() };
    } catch (error) {
      handleStaleChunk();
      throw error; // no reload: ErrorBoundary says so
    }
  });

  function Page(props: P) {
    // React's lazy() always shows the fallback for a moment, even when the
    // code is already here. Chosen once, so the page never starts over.
    const [Ready] = useState<ComponentType<P>>(() => code.ready ?? (Waiting as unknown as ComponentType<P>));
    return <Ready {...props} />;
  }
  return Object.assign(Page, { preload: code.preload });
}

/**
  A dialog: nothing in the page until it is opened, and after that it stays,
  so it can animate its closing. If the download fails it says so and closes,
  so pressing the button again tries again.
*/
export function lazyDialog<P extends { onClose: () => void }>(load: Load<P>, isOpen: (props: P) => boolean) {
  const code = remember(load);

  function Dialog(props: P) {
    const [Ready, setReady] = useState<ComponentType<P> | null>(() => code.ready);
    const { show } = useToast();
    const { onClose } = props;
    const wanted = isOpen(props) && !Ready;

    useEffect(() => {
      if (!wanted) return;
      let gone = false;
      code.get().then(
        (component) => !gone && setReady(() => component),
        () => {
          handleStaleChunk();
          if (gone) return;
          show({ kind: 'error', key: 'dialog', text: 'Couldn’t open that. Check your connection and try again.' });
          onClose();
        },
      );
      return () => {
        gone = true;
      };
    }, [wanted, onClose, show]);

    return Ready && <Ready {...props} />;
  }
  return Object.assign(Dialog, { preload: code.preload });
}
