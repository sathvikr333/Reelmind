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
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from app.config import settings

# Argon2id with the library's defaults (memory-hard: each guess costs real
# memory and time, which makes brute force on stolen hashes expensive).
_hasher = PasswordHasher()

# Used when the email doesn't exist, so a failed login takes as long either
# way. Otherwise response time would reveal which emails have accounts.
_DUMMY_HASH = _hasher.hash("not-a-real-password")

JWT_ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    """Salted Argon2id hash; the salt and settings are stored inside it."""
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    """Constant-time check. Pass None for "no such user" (still does the work)."""
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    """True if the hash used weaker settings than today's: re-hash on login."""
    return _hasher.check_needs_rehash(password_hash)


def create_access_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    claims = {
        "sub": str(user_id),  # "subject": who the token is about
        "iat": now,  # issued at
        "exp": now + timedelta(minutes=settings.access_token_minutes),  # expiry, checked by decode
        "type": "access",
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> int | None:
    """The user id, or None if the token is forged, expired or malformed."""
    try:
        # algorithms=[...] is essential: never let the token choose its own
        # algorithm (the classic "alg: none" attack).
        claims = jwt.decode(token, settings.jwt_secret, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
    if claims.get("type") != "access":
        return None
    try:
        return int(claims["sub"])
    except (KeyError, ValueError):
        return None


def new_refresh_token() -> tuple[str, str]:
    """(raw token for the cookie, its hash for the database)."""
    raw = secrets.token_urlsafe(48)  # 384 random bits: unguessable
    return raw, hash_refresh_token(raw)


def hash_refresh_token(raw: str) -> str:
    # SHA-256 (fast) is right here, unlike for passwords: the token is already
    # long and random, so there is nothing to brute-force.
    return hashlib.sha256(raw.encode()).hexdigest()
