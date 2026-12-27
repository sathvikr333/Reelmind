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
        self._until: OrderedDict[Hashable, float] = OrderedDict()
        self._lock = threading.Lock()  # sync routes run in several threads

    def add(self, key: Hashable, seconds: float) -> None:
        with self._lock:
            self._until[key] = self._clock() + seconds
            self._until.move_to_end(key)
            while len(self._until) > self.max_items:
                self._until.popitem(last=False)

    def __contains__(self, key: Hashable) -> bool:
        with self._lock:
            until = self._until.get(key)
            if until is None:
                return False
            if until <= self._clock():
                del self._until[key]
                return False
            self._until.move_to_end(key)
            return True

    def __len__(self) -> int:
        return len(self._until)

    def clear(self) -> None:
        with self._lock:
            self._until.clear()
