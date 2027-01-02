"""Shared FastAPI dependencies for routes that need a signed-in user."""

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app import rls
from app.database import get_db
from app.models import User
from app.security import decode_access_token

# Reads "Authorization: Bearer <token>". auto_error=False so we can answer
# with our own 401 message. It also adds the "Authorize" button to /docs.
_bearer = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    """Authentication: WHO is calling. Any route that adds
    `user: User = Depends(get_current_user)` is closed to anonymous callers."""
    claims = decode_access_token(credentials.credentials) if credentials else None
    if claims:
        rls.act_as(db, claims[0])  # the token is signed: this IS who they say
    user = db.get(User, claims[0]) if claims else None
    # An older version = issued before "log out everywhere" or a password change.
    if user is None or user.token_version != claims[1]:
        # 401 = "we don't know who you are" (403 would mean "we know, and no").
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not signed in, or the session expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def get_optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User | None:
    """For public pages that show MORE to some people (your connections).

    No token = a guest. A token that is expired or wrong is still a 401, not a
    guest: the frontend then renews it and tries again, instead of silently
    showing less than the person may see."""
    return get_current_user(credentials, db) if credentials else None
