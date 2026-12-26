"""Shared FastAPI dependencies for routes that need a signed-in user."""

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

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
    user_id = decode_access_token(credentials.credentials) if credentials else None
    user = db.get(User, user_id) if user_id is not None else None
    if user is None:
        # 401 = "we don't know who you are" (403 would mean "we know, and no").
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not signed in, or the session expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user
