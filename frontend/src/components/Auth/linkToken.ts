import { useEffect, useState } from 'react';

/*
  Email links carry their secret after a "#", which browsers never send to a
  server. Read it once, then take it out of the address bar so it doesn't stay
  in the history or get copied by accident.
*/
const readLinkToken = (): string | null => new URLSearchParams(window.location.hash.slice(1)).get('token');

function hideLinkToken(): void {
  if (window.location.hash) {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }
}

/** The token of the link that opened the page, or of one pasted into the same tab later. */
export function useLinkToken() {
  const [token, setToken] = useState(readLinkToken);
  useEffect(() => {
    hideLinkToken();
    // A new "#token=..." on the same page doesn't remount it: listen for it.
    const read = () => {
      const next = readLinkToken();
      if (next) setToken(next);
      hideLinkToken();
    };
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return [token, setToken] as const;
}
