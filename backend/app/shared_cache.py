"""Answers that are the same for every visitor, kept for a few minutes.

With REDIS_URL set, all copies of the API share one cache; without it each
process keeps its own in memory. Either way values are stored as JSON (never
pickle: reading a pickle can run code), and a cache that is broken or slow is
only ever a miss: the database still has the answer.

Keys carry a generation number per namespace. bump() raises it, which makes
every older entry unreachable at once, without searching for them; they then
expire on their own.

Film lists include ReelMind's community counters, which may therefore be up to
the list's lifetime (5 minutes) old. Ratings don't bump anything on purpose:
that would empty the cache all day long. The film page itself isn't cached.
"""

import hashlib
import json
import logging
import threading
from collections.abc import Callable
from functools import lru_cache

from app.breaker import Breaker
from app.cache import TTLCache
from app.config import settings

log = logging.getLogger("reelmind.cache")

PREFIX = "reelmind:v1"  # change v1 when the meaning of stored values changes
TIMEOUT_SECONDS = 0.3  # a cache slower than this is no help
FOLLOW_SECONDS = 5  # waiting for another thread that is building the same answer
MAX_VALUE_BYTES = 256 * 1024
MEMORY_ITEMS = 128  # x MAX_VALUE_BYTES: 32 MB at the very worst

breaker = Breaker(cooldown=30, name="The shared cache (Redis)")
_memory = TTLCache(MEMORY_ITEMS)
_generations: dict[str, int] = {}


class _Flight:
    def __init__(self) -> None:
        self.done = threading.Event()
        self.value = None


_flights: dict[str, _Flight] = {}
_lock = threading.Lock()


@lru_cache(maxsize=1)
def _connect(url: str):
    """None if the address or the library is unusable: memory is used then."""
    try:
        # Imported only when configured.
        import redis
        from redis.backoff import NoBackoff
        from redis.retry import Retry

        return redis.Redis.from_url(
            url,
            socket_timeout=TIMEOUT_SECONDS,
            socket_connect_timeout=TIMEOUT_SECONDS,
            retry=Retry(NoBackoff(), 0),  # a visitor is waiting
        )
    except (ImportError, ValueError) as error:
        # The type only: the address may hold a password.
        log.error("REDIS_URL can't be used (%s): caching in memory", type(error).__name__)
        return None


def _client():
    return _connect(settings.redis_url) if settings.redis_url else None


_FAILED = object()


def _ask(command: Callable):
    if not breaker.allow():
        return _FAILED
    try:
        answer = command(_client())
    except Exception:  # whatever goes wrong in there must not reach the visitor
        breaker.failure()  # logs once, when it opens
        return _FAILED
    breaker.success()
    return answer


def _full_key(namespace: str, key: str) -> str | None:
    """None while Redis can't be asked."""
    if _client() is None:
        generation = _generations.get(namespace, 0)
    else:
        stored = _ask(lambda redis: redis.get(f"{PREFIX}:gen:{namespace}"))
        if stored is _FAILED:
            return None
        generation = int(stored) if stored and stored.isdigit() else 0
    # Hashed: keys are made from what visitors type, at any length.
    return f"{PREFIX}:{namespace}:{generation}:{hashlib.sha256(key.encode()).hexdigest()}"


def _read(full_key: str):
    local = _client() is None
    text = _memory.get(full_key) if local else _ask(lambda redis: redis.get(full_key))
    if text is None or text is _FAILED:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return None


def _write(full_key: str, value, seconds: float) -> None:
    text = json.dumps(value, separators=(",", ":"))
    if len(text) > MAX_VALUE_BYTES:
        return
    if _client() is None:
        _memory.set(full_key, text, seconds)
    else:
        _ask(lambda redis: redis.set(full_key, text, px=int(seconds * 1000)))


def get(namespace: str, key: str):
    """The stored value, or None."""
    full_key = _full_key(namespace, key)
    return None if full_key is None else _read(full_key)


def set(namespace: str, key: str, value, seconds: float) -> None:
    full_key = _full_key(namespace, key)
    if full_key is not None:
        _write(full_key, value, seconds)


def delete(namespace: str, key: str) -> None:
    full_key = _full_key(namespace, key)
    if full_key is None:
        return
    if _client() is None:
        _memory.discard(full_key)
    else:
        _ask(lambda redis: redis.delete(full_key))


def state() -> str:
    """For /health."""
    if _client() is None:
        return "in memory"
    return "down" if _ask(lambda redis: redis.ping()) is _FAILED else "connected"


def bump(namespace: str) -> bool:
    """Forget everything in a namespace. False if Redis couldn't be told."""
    client = _client()
    if client is None:
        with _lock:
            _generations[namespace] = _generations.get(namespace, 0) + 1
        return True
    # Tried even with the breaker open: a script asks once, and means it.
    try:
        client.incr(f"{PREFIX}:gen:{namespace}")
    except Exception as error:
        log.warning("could not clear the shared cache: %s", type(error).__name__)
        return False
    return True


def invalidate_movies() -> bool:
    """For scripts that change films. Only Redis is shared with the running
    API: without it, lists there expire on their own."""
    return bump("movies")


def cached(namespace: str, key: str, seconds: float, build: Callable, parse: Callable = lambda value: value):
    """parse(the stored value), or parse(build()) and keep build()'s result.

    `parse` raising ValueError means the stored value is unusable. When many
    threads miss at once, one builds and the others take its answer."""
    # Read once: an answer built while someone bumps is filed under the OLD
    # generation, where nobody will find it.
    full_key = _full_key(namespace, key)
    if full_key is None:
        return parse(build())  # no cache right now: nobody waits for anybody
    stored = _read(full_key)
    if stored is not None:
        try:
            return parse(stored)
        except ValueError:
            log.warning("ignoring an unusable cache entry in %s", namespace)

    with _lock:
        flight = _flights.get(full_key)
        leading = flight is None
        if leading:
            flight = _flights[full_key] = _Flight()
    if not leading:
        if flight.done.wait(FOLLOW_SECONDS) and flight.value is not None:
            return parse(flight.value)
        return parse(build())  # the other one failed or is very slow
    try:
        value = build()
        parsed = parse(value)
        flight.value = value
        _write(full_key, value, seconds)
        return parsed
    finally:
        with _lock:
            del _flights[full_key]
        flight.done.set()


def reset() -> None:
    """Forget what this process holds (tests start from a clean state)."""
    _memory.clear()
    _generations.clear()
    breaker.reset()
