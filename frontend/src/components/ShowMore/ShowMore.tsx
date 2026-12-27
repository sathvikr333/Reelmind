import { useEffect, useRef, useState } from 'react';
import './ShowMore.css';

interface ShowMoreProps {
  /** What usePaged() returned. */
  paged: { next: string | null; loading: boolean; failed: boolean; loadMore: () => void };
}

/*
  The button under a cursor-paged list; nothing if one page was enough.
  After the last page the button goes away, and keyboard focus with it, so
  focus moves to the sentence that takes its place.
*/
export function ShowMore({ paged }: ShowMoreProps) {
  const [used, setUsed] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const finished = used && !paged.next;

  useEffect(() => {
    if (finished && document.activeElement === document.body) boxRef.current?.focus();
  }, [finished]);

  if (!paged.next && !used) return null;
  return (
    <div className="show-more" ref={boxRef} tabIndex={-1}>
      {paged.next ? (
        <button
          type="button"
          className="btn btn--ghost"
          aria-disabled={paged.loading || undefined}
          onClick={() => {
            if (paged.loading) return;
            setUsed(true);
            paged.loadMore();
          }}
        >
          {paged.loading ? 'Loading…' : 'Show more'}
        </button>
      ) : (
        <p>That’s everything.</p>
      )}
      {paged.failed && <span role="alert">Couldn’t load more. Try again.</span>}
    </div>
  );
}
