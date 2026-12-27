import { useEffect } from 'react';

/** The browser tab's name. `null` while the page doesn't know it yet. */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (title !== null) document.title = title ? `${title} · ReelMind` : 'ReelMind';
  }, [title]);
}
