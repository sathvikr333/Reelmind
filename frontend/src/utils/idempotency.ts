/*
  "Create a group" sent twice because an answer got lost would make two
  groups. So such a request carries a random id, and the server answers a
  repeat with what the first one made (backend/app/idempotency.py).
*/

/** A random UUID. crypto.randomUUID only exists on https and localhost. */
export function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/*
  Remembers the id of every submission that hasn't succeeded yet. Sending the
  same content again is a retry and gets the same id; other content, or the
  same content after a success (a rewatch), is new and gets its own.
*/
export function submissionKeys() {
  const open = new Map<string, string>();
  return async function submit<T>(content: unknown, send: (key: string) => Promise<T>): Promise<T> {
    const id = JSON.stringify(content);
    const key = open.get(id) ?? randomId();
    open.set(id, key);
    const result = await send(key);
    open.delete(id);
    return result;
  };
}
