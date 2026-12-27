"""Rate limiting: "at most N attempts per key per time window".

Used to slow down password guessing (and sign-up spam). Fixed windows: the
clock is cut into slices (e.g. 15 minutes) and each key gets a counter per
slice. Simple and cheap; the known weakness is that a burst can straddle two
slices (up to 2 x limit in a short time), which is fine for login guarding.
A sliding window or token bucket fixes that if it ever matters.

The counters live in Postgres (table rate_limit_hits), not in a Python dict:
a real deployment runs several API processes, maybe on several servers, and
an in-memory counter would let an attacker get N tries PER PROCESS. With the
database every process sees the same count. The upsert below is atomic, so
two simultaneous requests can't both read "4" and both write "5".
When traffic grows, the same two functions move to Redis (INCR + EXPIRE).
"""

import math
import random
import time
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import HTTPException, Request, status
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import RateLimitHit


@dataclass(frozen=True)
class Limit:
    name: str  # e.g. "login:ip"; the key is name + ":" + the thing counted
    max_hits: int
    window_seconds: int


def _window_start(window_seconds: int, now: float) -> datetime:
    start = math.floor(now / window_seconds) * window_seconds
    return datetime.fromtimestamp(start, UTC)


def retry_after(limit: Limit, now: float | None = None) -> int:
    """Seconds until the current window ends (for the Retry-After header)."""
    now = time.time() if now is None else now
    return max(1, int(limit.window_seconds - (now % limit.window_seconds)))


def count(db: Session, limit: Limit, subject: str) -> int:
    """How many hits this subject has in the current window."""
    stmt = select(RateLimitHit.hits).where(
        RateLimitHit.key == f"{limit.name}:{subject}",
        RateLimitHit.window_start == _window_start(limit.window_seconds, time.time()),
    )
    return db.scalar(stmt) or 0


def hit(db: Session, limit: Limit, subject: str) -> int:
    """Add one hit and return the new count. The caller commits."""
    stmt = (
        insert(RateLimitHit)
        .values(key=f"{limit.name}:{subject}", window_start=_window_start(limit.window_seconds, time.time()), hits=1)
        .on_conflict_do_update(index_elements=["key", "window_start"], set_={"hits": RateLimitHit.hits + 1})
        .returning(RateLimitHit.hits)
    )
    hits = db.execute(stmt).scalar_one()
    # Housekeeping: about 1 call in 100 deletes windows older than a day,
    # so the table stays small without a separate cleanup job.
    if random.random() < 0.01:  # noqa: S311 (not security: just "sometimes")
        db.execute(delete(RateLimitHit).where(RateLimitHit.window_start < func.now() - func.make_interval(0, 0, 0, 1)))
    return hits


def too_many(limit: Limit) -> HTTPException:
    """429 Too Many Requests, with Retry-After so clients know when to retry."""
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        "Too many attempts. Please wait a few minutes and try again.",
        headers={"Retry-After": str(retry_after(limit))},
    )


def client_ip(request: Request) -> str:
    """The caller's IP. Behind a proxy (Render, Nginx) every request comes from
    the proxy, so uvicorn must run with --proxy-headers and
    --forwarded-allow-ips set to the proxy, which makes request.client the
    real caller (from X-Forwarded-For). Never trust that header from anyone
    else: a client can write any IP into it."""
    return request.client.host if request.client else "unknown"
