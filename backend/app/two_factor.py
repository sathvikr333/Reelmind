"""Two-factor sign-in: codes from an authenticator app (TOTP) and recovery codes.

The app and the server share a secret; both turn "secret + the current half
minute" into six digits (RFC 6238). The server needs the secret itself to do
that, so it can't be hashed like a password: it is encrypted with
TWO_FACTOR_KEY, which lives outside the database. A leaked database alone then
gives away no codes.

Nothing here logs a secret or a code.
"""

import base64
import logging
import re
import secrets
import time

import pyotp
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import status
from sqlalchemy import delete, func, insert, or_, select, update
from sqlalchemy.orm import Session

from app import ratelimit
from app.config import settings
from app.errors import ApiError
from app.models import RecoveryCode, TwoFactor
from app.observability import security_event
from app.security import hash_token

PERIOD = 30  # seconds per code
DRIFT_STEPS = 1  # a phone clock may be this many codes early or late
RECOVERY_CODES = 10
ISSUER = "ReelMind"

# Six digits are only a million possibilities, so guesses are what must be
# limited (see `tries`). Without the limit per day, somebody who knows the
# password could keep guessing for months and get a fair chance.
WINDOW = 15 * 60
CODE_USER = ratelimit.Limit("two_factor:user", 10, WINDOW)
CODE_DAY = ratelimit.Limit("two_factor:day", 30, 24 * 60 * 60)
WARN_AT = 5  # wrong codes in a day before the owner gets an email
CODE_USER_IP = ratelimit.Limit("two_factor:user_ip", 5, WINDOW)
CODE_IP = ratelimit.Limit("two_factor:ip", 50, WINDOW)

_TOTP = re.compile(r"[0-9]{6}")  # not \d: that also matches other alphabets' digits
_RECOVERY = re.compile(r"[A-Z2-7]{16}")


def keys() -> list[str]:
    return [k.strip() for k in (settings.two_factor_key or "").split(",") if k.strip()]


def available() -> bool:
    return bool(keys())


def unavailable() -> ApiError:
    return ApiError(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "Authenticator codes can't be checked right now. A recovery code still works for signing in.",
        "two_factor_unavailable",
    )


# ---------- the secret ----------


def _box() -> MultiFernet:
    """The first key encrypts, every key decrypts: that is how keys rotate."""
    if not available():
        raise unavailable()
    return MultiFernet([Fernet(k) for k in keys()])


def new_secret() -> str:
    return pyotp.random_base32()  # 160 random bits


def encrypt_secret(user_id: int, secret: str) -> str:
    # The account is inside the encrypted value, which also detects changes:
    # a row copied to another account is refused.
    return _box().encrypt(f"{user_id}:{secret}".encode()).decode()


def decrypt_secret(user_id: int, stored: str) -> str:
    """Raises 503 whenever it can't: never "no 2FA, come in"."""
    try:
        owner, _, secret = _box().decrypt(stored.encode()).decode().partition(":")
    except InvalidToken:
        owner, secret = None, ""
    if owner != str(user_id):
        security_event("two_factor_secret_unreadable", level=logging.ERROR, user_id=user_id)
        raise unavailable()
    return secret


def otpauth_uri(secret: str, username: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=username, issuer_name=ISSUER)


# ---------- authenticator codes ----------


def clean(code: str) -> str:
    """People type "123 456" and "abcd-efgh-..."."""
    return re.sub(r"[\s-]", "", code).upper()


def match_step(secret: str, code: str, at: float) -> int | None:
    """Which half minute the code belongs to, or None."""
    if not _TOTP.fullmatch(code):
        return None
    totp = pyotp.TOTP(secret)
    current = int(at // PERIOD)
    found = None
    for step in range(current - DRIFT_STEPS, current + DRIFT_STEPS + 1):
        if secrets.compare_digest(totp.generate_otp(step), code):
            found = step
    return found


def use_totp(db: Session, user_id: int, code: str) -> bool:
    """Check a code and use it up. The caller commits."""
    stored = db.scalar(select(TwoFactor.secret_encrypted).where(TwoFactor.user_id == user_id))
    if stored is None:
        return False
    secret = decrypt_secret(user_id, stored)
    step = match_step(secret, clean(code), time.time())
    if step is None:
        return False
    # One atomic statement: of two requests with the same code, the second
    # waits for the first and then finds the step already used.
    used = db.scalar(
        update(TwoFactor)
        .where(TwoFactor.user_id == user_id, or_(TwoFactor.last_step.is_(None), TwoFactor.last_step < step))
        # Encrypted again with today's first key, so an old key can be retired.
        .values(last_step=step, secret_encrypted=encrypt_secret(user_id, secret))
        .returning(TwoFactor.user_id)
    )
    return used is not None


# ---------- recovery codes ----------


def new_recovery_codes(db: Session, user_id: int) -> list[str]:
    """A fresh set; any older ones stop working. The caller commits."""
    # 10 random bytes = 80 bits = 16 letters and digits, shown in fours.
    raw = [base64.b32encode(secrets.token_bytes(10)).decode() for _ in range(RECOVERY_CODES)]
    db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id))
    # SHA-256 (fast) is right here, unlike for passwords: nobody can try 2^80
    # possibilities, however quick each try is.
    db.execute(insert(RecoveryCode), [{"user_id": user_id, "code_hash": hash_token(code)} for code in raw])
    return ["-".join(code[i : i + 4] for i in range(0, 16, 4)) for code in raw]


def use_recovery_code(db: Session, user_id: int, code: str) -> bool:
    code = clean(code)
    if not _RECOVERY.fullmatch(code):
        return False
    # Found and removed in one statement, so it works exactly once.
    used = db.scalar(
        delete(RecoveryCode)
        .where(RecoveryCode.user_id == user_id, RecoveryCode.code_hash == hash_token(code))
        .returning(RecoveryCode.id)
    )
    if used is None:
        return False
    security_event("recovery_code_used", user_id=user_id)
    return True


def tries(user_id: int, code: str, ip: str | None = None) -> list[tuple[ratelimit.Limit, str]]:
    """What a try with this code counts against, the narrowest first: an
    address that is blocked already doesn't use up the account's tries.

    A recovery code is 80 random bits, so it can't be guessed. Trying one
    doesn't count for the account, and works when the account's tries are used
    up: somebody else's guessing never locks the owner out completely."""
    counted = [(CODE_IP, ip)] if ip else []
    if _RECOVERY.fullmatch(clean(code)):
        return counted
    if ip:
        counted.append((CODE_USER_IP, f"{user_id}|{ip}"))
    return [*counted, (CODE_USER, str(user_id)), (CODE_DAY, str(user_id))]


def use_code(db: Session, user_id: int, code: str) -> bool:
    """Either kind. Recovery codes need no key: they work even without it."""
    if _TOTP.fullmatch(clean(code)):
        return use_totp(db, user_id, code)
    return use_recovery_code(db, user_id, code)


def is_enabled(db: Session, user_id: int) -> bool:
    enabled = select(TwoFactor.user_id).where(TwoFactor.user_id == user_id, TwoFactor.enabled_at.is_not(None))
    return db.scalar(enabled) is not None


def recovery_codes_left(db: Session, user_id: int) -> int:
    return db.scalar(select(func.count()).select_from(RecoveryCode).where(RecoveryCode.user_id == user_id))
