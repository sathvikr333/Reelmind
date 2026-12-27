"""Accounts: register, log in, refresh, log out, and "who am I".

How a session works:
1. Register or log in -> the response body has a short-lived ACCESS token
   (JWT, 15 min) and the response sets a REFRESH token cookie (30 days,
   httpOnly so JavaScript can't read it, path /auth so it is only sent here).
2. The frontend keeps the access token in memory and sends it as
   "Authorization: Bearer ..." on API calls.
3. When it expires (or after a page reload, when memory is empty), the
   frontend calls POST /auth/refresh; the cookie goes along automatically and
   a new pair comes back. The old refresh token is revoked: rotation.
4. Log out revokes the refresh token and deletes the cookie.
"""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import ratelimit
from app.config import settings
from app.database import get_db
from app.deps import get_current_user
from app.models import RefreshToken, User
from app.schemas import AuthOut, LoginIn, RegisterIn, UserOut
from app.security import (
    create_access_token,
    hash_password,
    hash_refresh_token,
    needs_rehash,
    new_refresh_token,
    verify_password,
)

router = APIRouter(tags=["auth"])

REFRESH_COOKIE = "rm_refresh"
# Two tabs that reload at the same moment both send the same refresh token.
# The second arrives just after the first revoked it. Within this window
# that's treated as a race, not as theft.
REUSE_GRACE = timedelta(seconds=30)

# Password guessing limits (failed logins in a 15-minute window).
# Three keys, because attacks come in three shapes:
#   one IP trying one account      -> email+ip, tight (10)
#   many IPs (a botnet) on one acct -> email, looser (50) so an attacker
#                                      can't easily lock the real owner out
#   one IP trying many accounts     -> ip (100; offices/NAT share an IP)
WINDOW = 15 * 60
LOGIN_LIMITS = (
    ratelimit.Limit("login:email_ip", 10, WINDOW),
    ratelimit.Limit("login:email", 50, WINDOW),
    ratelimit.Limit("login:ip", 100, WINDOW),
)
REGISTER_LIMIT = ratelimit.Limit("register:ip", 20, 60 * 60)  # sign-ups per IP per hour


def _now() -> datetime:
    return datetime.now(UTC)


def _set_refresh_cookie(response: Response, raw: str) -> None:
    response.set_cookie(
        REFRESH_COOKIE,
        raw,
        max_age=settings.refresh_token_days * 24 * 3600,
        httponly=True,  # invisible to JavaScript: an injected script can't steal it
        secure=settings.cookie_secure,  # HTTPS only in production
        samesite=settings.cookie_samesite,  # "lax": not sent on cross-site POSTs, blocks CSRF
        path=settings.cookie_path,  # only sent to the auth endpoints, not every request
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        REFRESH_COOKIE,
        path=settings.cookie_path,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
    )


def _start_session(db: Session, user: User, response: Response) -> AuthOut:
    """Store a new refresh token (hashed), set its cookie, return an access token."""
    raw, token_hash = new_refresh_token()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=token_hash,
            expires_at=_now() + timedelta(days=settings.refresh_token_days),
        )
    )
    db.commit()
    _set_refresh_cookie(response, raw)
    return AuthOut(
        access_token=create_access_token(user.id),
        expires_in=settings.access_token_minutes * 60,
        user=UserOut.model_validate(user),
    )


def _unauthorized(response: Response, detail: str) -> HTTPException:
    _clear_refresh_cookie(response)
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail)


@router.post("/auth/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    """Create an account and sign it in."""
    ip = ratelimit.client_ip(request)
    hits = ratelimit.hit(db, REGISTER_LIMIT, ip)
    db.commit()  # every attempt counts, even ones that fail below with 409
    if hits > REGISTER_LIMIT.max_hits:
        raise ratelimit.too_many(REGISTER_LIMIT)
    # Usernames are compared ignoring case, so "Alice" can't impersonate "alice".
    if db.scalar(select(User.id).where(func.lower(User.username) == body.username.lower())):
        raise HTTPException(status.HTTP_409_CONFLICT, "That username is taken.")
    if db.scalar(select(User.id).where(User.email == body.email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "That email is already registered. Try logging in.")

    user = User(username=body.username, email=body.email, password_hash=hash_password(body.password))
    db.add(user)
    try:
        db.flush()  # INSERT now, so a duplicate fails here...
    except IntegrityError:
        # ...e.g. two sign-ups with the same email in the same instant: both
        # passed the checks above, and the UNIQUE constraint stops the second.
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That username or email is already registered.")
    return _start_session(db, user, response)


@router.post("/auth/login", response_model=AuthOut)
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = ratelimit.client_ip(request)
    subjects = (f"{body.email}|{ip}", body.email, ip)  # one per LOGIN_LIMITS entry
    # Checked BEFORE the password: once over the limit, even the right
    # password is refused until the window ends, or guessing could go on.
    for limit, subject in zip(LOGIN_LIMITS, subjects, strict=True):
        if ratelimit.count(db, limit, subject) >= limit.max_hits:
            raise ratelimit.too_many(limit)

    user = db.scalar(select(User).where(User.email == body.email))
    # verify_password does the full (slow) check even when the user doesn't
    # exist, and the message is the same either way: no way to learn which
    # emails have accounts.
    # Always run the hash check FIRST (no short-circuit on a missing user),
    # so the response time doesn't reveal whether the email exists.
    password_ok = verify_password(user.password_hash if user else None, body.password)
    if user is None or not password_ok:
        # Only FAILED attempts count, so normal sign-ins never hit a limit.
        for limit, subject in zip(LOGIN_LIMITS, subjects, strict=True):
            ratelimit.hit(db, limit, subject)
        db.commit()  # keep the counts even though this request fails
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password.")
    if needs_rehash(user.password_hash):
        # Hashing settings got stronger since this hash was made: upgrade it
        # now, the only moment we have the plain password.
        user.password_hash = hash_password(body.password)
    return _start_session(db, user, response)


@router.post("/auth/refresh", response_model=AuthOut)
def refresh(
    response: Response,
    rm_refresh: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
):
    """Swap a valid refresh cookie for a new access token AND a new refresh
    token. Called after a page reload and whenever the access token expires."""
    if not rm_refresh:
        raise _unauthorized(response, "Not signed in.")
    token = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(rm_refresh)))
    if token is None or token.expires_at <= _now():
        raise _unauthorized(response, "Session expired. Please log in again.")

    if token.revoked_at is not None:
        if _now() - token.revoked_at > REUSE_GRACE:
            # A token that was already exchanged is being used again: someone
            # holds a copy. Revoke every session of this user (they log in
            # again; the thief's copy dies too).
            db.execute(
                update(RefreshToken)
                .where(RefreshToken.user_id == token.user_id, RefreshToken.revoked_at.is_(None))
                .values(revoked_at=_now())
            )
            db.commit()
        raise _unauthorized(response, "Session expired. Please log in again.")

    token.revoked_at = _now()  # rotation: this token is now used up
    user = db.get(User, token.user_id)
    if user is None:  # can't normally happen: ON DELETE CASCADE removes tokens with their user
        raise _unauthorized(response, "Session expired. Please log in again.")
    return _start_session(db, user, response)


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response, rm_refresh: str | None = Cookie(default=None), db: Session = Depends(get_db)):
    """Revoke this browser's session. Safe to call when already logged out."""
    if rm_refresh:
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.token_hash == hash_refresh_token(rm_refresh), RefreshToken.revoked_at.is_(None))
            .values(revoked_at=_now())
        )
        db.commit()
    _clear_refresh_cookie(response)
    # The access token can't be revoked (no lookup); it dies within 15 minutes,
    # and the frontend forgets it immediately.


@router.get("/users/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)):
    return user
