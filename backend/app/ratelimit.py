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

import ipaddress
import math
import random
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import HTTPException, Request, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.config import settings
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


def count(db: Session, limit: Limit, subject: str) -> int:
    """How many so far, without adding one."""
    window = _window_start(limit.window_seconds, time.time())
    return (
        db.scalar(
            select(RateLimitHit.hits).where(
                RateLimitHit.key == f"{limit.name}:{subject}", RateLimitHit.window_start == window
            )
        )
        or 0
    )


def refund(db: Session, limit: Limit, subject: str) -> None:
    """Take one hit back: the attempt turned out to be fine. The caller commits."""
    db.execute(
        update(RateLimitHit)
        .where(
            RateLimitHit.key == f"{limit.name}:{subject}",
            RateLimitHit.window_start == _window_start(limit.window_seconds, time.time()),
            RateLimitHit.hits > 0,
        )
        .values(hits=RateLimitHit.hits - 1)
    )


def enforce(db: Session, limit: Limit, subject: str | int) -> None:
    """Count one action and refuse it (429) if that is over the limit."""
    hits = hit(db, limit, str(subject))
    db.commit()
    if hits > limit.max_hits:
        raise too_many(limit)


def enforce_all(db: Session, counted: list[tuple[Limit, str]]) -> None:
    """The same for several limits, stopping at the first that is full."""
    for limit, subject in counted:
        enforce(db, limit, subject)


def too_many(limit: Limit) -> HTTPException:
    """429 Too Many Requests, with Retry-After so clients know when to retry."""
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        "Too many attempts. Please wait a few minutes and try again.",
        headers={"Retry-After": str(retry_after(limit))},
    )


def _clean_ip(value: str | None) -> str | None:
    """A normalised address, or None if it isn't one. IPv6 is cut to its /64:
    one home gets billions of addresses there, so counting each is useless."""
    try:
        address = ipaddress.ip_address((value or "").strip())
    except ValueError:
        return None
    if address.version == 6:
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network((address, 64), strict=False).network_address)
    return str(address)


def _who(request: Request) -> tuple[str, str]:
    sent = request.headers.get("x-reelmind-proxy", "")
    if settings.proxy_secret and secrets.compare_digest(sent.encode(), settings.proxy_secret.encode()):
        forwarded = _clean_ip(request.headers.get("x-reelmind-client-ip"))
        if forwarded:
            return forwarded, "website"
    if settings.trust_cloudflare_ip:
        direct = _clean_ip(request.headers.get("cf-connecting-ip"))
        if direct:
            return direct, "cloudflare"
    host = request.client.host if request.client else None
    return _clean_ip(host) or host or "unknown", "socket"


def client_ip(request: Request) -> str:
    """The visitor's IP, from the most trustworthy source available.

    X-Forwarded-For is NOT used: anyone can call the API directly and write
    whatever they like in it, which would give them a fresh rate limit per
    request (or use up someone else's).

    1. Through our website: its middleware (frontend/middleware.ts) proves
       itself with PROXY_SECRET and passes on the visitor's address.
    2. Straight to the API: Cloudflare in front of Render sets
       CF-Connecting-IP and overwrites whatever the client sent.
    3. Otherwise: the address the connection came from."""
    return _who(request)[0]


def ip_source(request: Request) -> str:
    """Which of the three it was, for the logs: that shows after a deploy
    whether the proxy secret works."""
    return _who(request)[1]
