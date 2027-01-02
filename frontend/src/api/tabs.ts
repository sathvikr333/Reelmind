/*
  Tells the other open tabs when someone signs in or out. Only that fact and
  the user's id travel: never a token. BroadcastChannel where the browser has
  it, otherwise the `storage` event (which fires in every OTHER tab).
*/
import { storage } from '../utils/storage';
export type TabMessage = { type: 'signed-in'; userId: number } | { type: 'signed-out' };

const NAME = 'reelmind-auth';
const STORAGE_KEY = 'reelmind.authEvent';

// One channel object for both sending and receiving: a channel never hears
// its own messages.
let channel: BroadcastChannel | null = null;
const getChannel = () => (typeof BroadcastChannel === 'undefined' ? null : (channel ??= new BroadcastChannel(NAME)));

export function announce(message: TabMessage): void {
  const out = getChannel();
  if (out) out.postMessage(message);
  // `at` makes every value new, so the event fires even for a repeat.
  else storage.set(STORAGE_KEY, JSON.stringify({ ...message, at: Date.now() }));
}

export function onTabMessage(listener: (message: TabMessage) => void): () => void {
  const source = getChannel();
  if (source) {
    const handle = (event: MessageEvent<TabMessage>) => listener(event.data);
    source.addEventListener('message', handle);
    return () => source.removeEventListener('message', handle);
  }
  const handle = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY && event.newValue) listener(JSON.parse(event.newValue) as TabMessage);
  };
  window.addEventListener('storage', handle);
  return () => window.removeEventListener('storage', handle);
}
