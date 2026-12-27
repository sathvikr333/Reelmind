"""Sign-in sessions: one per device, kept alive by a rotating refresh token.

A session is a chain of refresh_tokens rows with the same session_id: each
refresh uses up the current token and adds the next. Shared by the auth
routes (sign in, refresh) and the account routes (devices, password).
"""

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Response
from sqlalchemy import ScalarSelect, delete, select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.models import RefreshToken, User
from app.schemas import AuthOut, UserOut
from app.security import create_access_token, new_token

REFRESH_COOKIE = "rm_refresh"
# Rotation renews the 30 days each time, so an active session would never
# end. After this long you sign in again, whatever happens.
MAX_SESSION_AGE = timedelta(days=180)


def now() -> datetime:
    return datetime.now(UTC)


def set_refresh_cookie(response: Response, raw: str) -> None:
    response.set_cookie(
        REFRESH_COOKIE,
        raw,
        max_age=settings.refresh_token_days * 24 * 3600,
        httponly=True,  # invisible to JavaScript: an injected script can't steal it
        secure=settings.cookie_secure,  # HTTPS only in production
        samesite=settings.cookie_samesite,  # "lax": not sent on cross-site POSTs, blocks CSRF
        path=settings.cookie_path,  # only sent to the auth endpoints, not every request
    )


def clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        REFRESH_COOKIE,
        path=settings.cookie_path,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
    )


def start(
    db: Session,
    user: User,
    response: Response,
    user_agent: str | None,
    *,
    session_id: uuid.UUID | None = None,
    started_at: datetime | None = None,
) -> AuthOut:
    """Store a refresh token (hashed), set its cookie, return an access token.
    With a session_id it continues that session; without, it begins one.

    Commits: when rotating, "old token used up" and "new token exists" are
    then ONE transaction, so a crash can't leave the user with neither."""
    raw, token_hash = new_token()
    started_at = started_at or now()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=token_hash,
            session_id=session_id or uuid.uuid4(),
            session_started_at=started_at,
            user_agent=(user_agent or "").replace("\x00", "")[:300] or None,
            expires_at=min(now() + timedelta(days=settings.refresh_token_days), started_at + MAX_SESSION_AGE),
        )
    )
    # Housekeeping: expired tokens are refused anyway. Used-up ones that have
    # not expired must stay, or a stolen copy could no longer be recognised.
    db.execute(delete(RefreshToken).where(RefreshToken.user_id == user.id, RefreshToken.expires_at < now()))
    # Built BEFORE the commit, while the user row is still locked. Afterwards
    # a waiting "log out everywhere" could raise token_version, and this old
    # session would be handed a token with the new version.
    answer = AuthOut(
        access_token=create_access_token(user.id, user.token_version),
        expires_in=settings.access_token_minutes * 60,
        user=UserOut.model_validate(user),
    )
    db.commit()
    set_refresh_cookie(response, raw)
    response.headers["Cache-Control"] = "no-store"  # the body holds a token
    return answer


def lock_user(db: Session, user_id: int | ScalarSelect) -> User | None:
    """The account, locked until commit. EVERYTHING that changes sessions
    takes this lock before it touches refresh_tokens. One order for all means
    no deadlocks, and a sign-out sees the token a refresh just added.
    (key_share: the lock doesn't hold up inserts that only refer to the user.)"""
    return db.scalar(
        select(User).where(User.id == user_id).with_for_update(key_share=True).execution_options(populate_existing=True)
    )


def owner_of(token_hash: str) -> ScalarSelect:
    return select(RefreshToken.user_id).where(RefreshToken.token_hash == token_hash).scalar_subquery()


def end_one(db: Session, user_id: int, session_id: uuid.UUID) -> None:
    """Sign one device out. The caller holds lock_user() and commits."""
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.session_id == session_id,
            RefreshToken.user_id == user_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now())
    )


def end_all(db: Session, user_id: int) -> None:
    """Sign every device out, at once. The caller commits.

    Revoking refresh tokens alone would leave access tokens working for up to
    15 minutes; the new token_version refuses those immediately."""
    db.execute(update(User).where(User.id == user_id).values(token_version=User.token_version + 1))
    db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now())
    )
