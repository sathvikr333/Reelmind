"""A small in-memory cache with a time limit AND a size limit.

Without a size limit, a cache keyed on user input (search text) is a slow
memory leak that anyone can trigger. When full, the least recently used
entry goes first. One per process: it resets on restart, which is fine for
"did we ask TMDB about this lately?".
"""

import threading
import time
from collections import OrderedDict
from collections.abc import Hashable


class TTLCache:
    def __init__(self, max_items: int, clock=time.monotonic) -> None:
        self.max_items = max_items
        self._clock = clock
        self._items: OrderedDict[Hashable, tuple[float, object]] = OrderedDict()  # key -> (until, value)
        self._lock = threading.Lock()  # sync routes run in several threads

    def set(self, key: Hashable, value: object, seconds: float) -> None:
        with self._lock:
            self._items[key] = (self._clock() + seconds, value)
            self._items.move_to_end(key)
            while len(self._items) > self.max_items:
                self._items.popitem(last=False)

    def add(self, key: Hashable, seconds: float) -> None:
        """Remember the key only, for callers that just ask `key in cache`."""
        self.set(key, None, seconds)

    def _live(self, key: Hashable) -> tuple[float, object] | None:
        """The entry if it hasn't expired. The caller holds the lock."""
        item = self._items.get(key)
        if item is None:
            return None
        if item[0] <= self._clock():
            del self._items[key]
            return None
        self._items.move_to_end(key)
        return item

    def get(self, key: Hashable) -> object | None:
        with self._lock:
            item = self._live(key)
            return None if item is None else item[1]

    def __contains__(self, key: Hashable) -> bool:
        with self._lock:
            return self._live(key) is not None

    def __len__(self) -> int:
        return len(self._items)

    def discard(self, key: Hashable) -> None:
        with self._lock:
            self._items.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
