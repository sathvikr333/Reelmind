"""Passwords and tokens. Everything security-sensitive lives in this file.

- Passwords: Argon2id hashes (argon2-cffi). Never stored or logged as text.
- Access token: a JWT signed with JWT_SECRET, valid 15 minutes, sent by the
  browser in the Authorization header. Checking it needs no database lookup.
- Refresh token: a long random string kept in an httpOnly cookie. The
  database stores only its SHA-256 hash, so a database leak doesn't leak
  usable tokens. Each use replaces it with a new one ("rotation").
"""

import hashlib
import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import status

from app.config import settings
from app.errors import ApiError

# Argon2id with the library's defaults (memory-hard: each guess costs real
# memory and time, which makes brute force on stolen hashes expensive).
_hasher = PasswordHasher()

# Used when the email doesn't exist, so a failed login takes as long either
# way. Otherwise response time would reveal which emails have accounts.
_DUMMY_HASH = _hasher.hash("not-a-real-password")

JWT_ALGORITHM = "HS256"


# Memory-hard hashing works against us too: 64 MB per hash, so a burst of
# sign-ins could use up the whole server. This gate lets a few run at once and
# makes a few more wait their turn (about 0.1 s each). The hash stays as strong.
# Everyone beyond that is told to come back: each waiting request occupies one
# of the server's ~40 threads, and with all of them waiting here nothing else
# would be answered at all.
_gate = threading.BoundedSemaphore(settings.password_hash_concurrency)
_queue = threading.BoundedSemaphore(settings.password_hash_concurrency + 8)
HASH_WAIT_SECONDS = 8


def _busy() -> ApiError:
    return ApiError(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "The server is busy. Please try again in a moment.",
        "busy",
        {"Retry-After": "5"},
    )


@contextmanager
def _hash_slot() -> Iterator[None]:
    if not _queue.acquire(blocking=False):
        raise _busy()
    try:
        if not _gate.acquire(timeout=HASH_WAIT_SECONDS):
            raise _busy()
        try:
            yield
        finally:
            _gate.release()
    finally:
        _queue.release()


def hash_password(password: str) -> str:
    """Salted Argon2id hash; the salt and settings are stored inside it."""
    with _hash_slot():
        return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    """Constant-time check. Pass None for "no such user" (still does the work)."""
    try:
        with _hash_slot():
            return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    """True if the hash used weaker settings than today's: re-hash on login."""
    return _hasher.check_needs_rehash(password_hash)


def create_access_token(user_id: int, version: int) -> str:
    now = datetime.now(UTC)
    claims = {
        "sub": str(user_id),  # "subject": who the token is about
        "iat": now,  # issued at
        "exp": now + timedelta(minutes=settings.access_token_minutes),  # expiry, checked by decode
        "type": "access",
        "ver": version,  # must equal users.token_version (see deps.py)
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> tuple[int, int] | None:
    """(user id, token version), or None if the token is forged, expired or malformed."""
    try:
        # algorithms=[...] is essential: never let the token choose its own
        # algorithm (the classic "alg: none" attack).
        claims = jwt.decode(token, settings.jwt_secret, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
    if claims.get("type") != "access":
        return None
    try:
        # Tokens issued before versions existed count as version 0.
        return int(claims["sub"]), int(claims.get("ver", 0))
    except (KeyError, ValueError):
        return None


# The half-way pass of a two-factor sign-in: the password was right, the code is
# still to come. Its own type, so it can never be used as an access token.
TICKET_MINUTES = 5


def create_two_factor_ticket(user_id: int, version: int) -> str:
    now = datetime.now(UTC)
    claims = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(minutes=TICKET_MINUTES),
        "type": "two_factor",
        "ver": version,  # a password change in the meantime voids it
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=JWT_ALGORITHM)


def decode_two_factor_ticket(ticket: str) -> tuple[int, int] | None:
    try:
        claims = jwt.decode(ticket, settings.jwt_secret, algorithms=[JWT_ALGORITHM], options={"require": ["exp"]})
        if claims.get("type") != "two_factor":
            return None
        return int(claims["sub"]), int(claims["ver"])
    except (jwt.PyJWTError, KeyError, ValueError, UnicodeError):
        return None


def new_token() -> tuple[str, str]:
    """(raw token for the cookie or email link, its hash for the database)."""
    raw = secrets.token_urlsafe(48)  # 384 random bits: unguessable
    return raw, hash_token(raw)


def hash_token(raw: str) -> str:
    # SHA-256 (fast) is right here, unlike for passwords: the token is already
    # long and random, so there is nothing to brute-force.
    return hashlib.sha256(raw.encode()).hexdigest()
