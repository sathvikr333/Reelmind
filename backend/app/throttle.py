"""A ceiling on requests per visitor, over all routes together.

The limits in ratelimit.py are precise and shared by every copy of the API,
but each costs a database write: fine for a login, too much for every page
view. This one is a counter in memory. With two copies a visitor could make
twice as many requests, which is still a ceiling. It stops a script from
keeping the small server and its database busy with cheap-looking reads.
"""

import threading
import time
from collections import OrderedDict

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app import ratelimit
from app.config import settings

WINDOW = 60
MAX_VISITORS = 10_000  # remembered at once: a bound on memory

clock = time.monotonic  # tests replace it
_lock = threading.Lock()
_seen: OrderedDict[str, tuple[int, int]] = OrderedDict()  # address -> (window, requests)


def reset() -> None:
    with _lock:
        _seen.clear()


def _over(address: str) -> bool:
    window = int(clock() // WINDOW)
    with _lock:
        started, requests = _seen.get(address, (window, 0))
        requests = requests + 1 if started == window else 1
        _seen[address] = (window, requests)
        _seen.move_to_end(address)
        if len(_seen) > MAX_VISITORS:
            _seen.popitem(last=False)
    return requests > settings.requests_per_minute


class ThrottleMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # /ping: the host's health check must never be turned away.
        counted = scope["type"] == "http" and scope["path"] != "/ping" and settings.requests_per_minute
        if counted and _over(ratelimit.client_ip(Request(scope))):
            wait = WINDOW - int(clock() % WINDOW)
            body = {"detail": "Too many requests. Please wait a minute and try again.", "code": "throttled"}
            await JSONResponse(body, 429, headers={"Retry-After": str(wait)})(scope, receive, send)
            return
        await self.app(scope, receive, send)
