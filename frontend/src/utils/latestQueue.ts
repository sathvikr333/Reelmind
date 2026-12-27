/*
  Sends changes one at a time, so they reach the SERVER in the order they were
  made. While a request is out, only the newest value per key waits: clicking
  3, 5, 8 quickly sends 3 and then 8.
*/
export function latestQueue<K, V>(
  send: (key: K, value: V) => Promise<void>,
  /** Only called when no newer value for this key is waiting. */
  failed: (key: K, error: unknown) => void,
) {
  const waiting = new Map<K, V>();
  let running = false;

  async function drain() {
    running = true;
    for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
      const [key, value] = next.value;
      waiting.delete(key);
      try {
        await send(key, value);
      } catch (error) {
        if (!waiting.has(key)) failed(key, error);
      }
    }
    running = false;
  }

  return {
    push(key: K, value: V) {
      waiting.set(key, value);
      if (!running) void drain();
    },
    /** True while something is being sent or waiting to be. */
    busy: () => running,
  };
}
