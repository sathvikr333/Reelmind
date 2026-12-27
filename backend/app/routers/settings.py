"""Your settings and profile picture."""

import asyncio
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session
from sqlalchemy.sql import cast

from app import images, mailer, ratelimit
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import User
from app.schemas import Features, Preferences, PreferencesEdit, PrivacyEdit, PrivacySettings, SettingsOut, UserOut
from app.storage import AVATAR_NAME, Storage, delete_quietly, get_storage, new_avatar_name

router = APIRouter(tags=["settings"])

UPLOAD_SECONDS = 30
UPLOADS = ratelimit.Limit("avatar:user", 20, 60 * 60)


@router.get("/features", response_model=Features)
def features(storage: Storage | None = Depends(get_storage)):
    return Features(email=mailer.enabled(), avatars=storage is not None)


@router.get("/me/settings", response_model=SettingsOut)
def read_settings(user: User = Depends(get_current_user)):
    return SettingsOut(
        privacy=PrivacySettings.model_validate(user), preferences=Preferences.model_validate(user.preferences)
    )


@router.patch("/me/settings/privacy", response_model=PrivacySettings)
def change_privacy(body: PrivacyEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Applies from the next request on: nothing is cached."""
    for field in body.model_fields_set:
        setattr(user, field, getattr(body, field))
    db.commit()
    return user


@router.patch("/me/settings/preferences", response_model=Preferences)
def change_preferences(body: PreferencesEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    # `||` merges inside Postgres, so two tabs changing two different
    # switches at once don't overwrite each other.
    changes = body.model_dump(include=body.model_fields_set)
    stored = db.scalar(
        update(User)
        .where(User.id == user.id)
        .values(preferences=User.preferences.op("||")(cast(changes, JSONB)))
        .returning(User.preferences)
    )
    db.commit()
    return Preferences.model_validate(stored)


# ---------- profile picture ----------


def require_uploads(storage: Storage | None = Depends(get_storage)) -> Storage:
    if storage is None:
        raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "Picture uploads aren't set up here.", "uploads_off")
    return storage


def may_upload(
    user: User = Depends(get_current_user),
    _: Storage = Depends(require_uploads),
    db: Session = Depends(get_db),
) -> int:
    """Everything that can refuse an upload BEFORE its 5 MB are read. Commits,
    which also gives the connection back: ten slow uploads would otherwise
    hold every one."""
    user_id = user.id
    ratelimit.enforce(db, UPLOADS, user_id)
    return user_id


# Whose pictures are being received or decoded right now. Each can take 5 MB
# plus the decoded pixels, on a server with 512 MB; one per person, so nobody
# takes every place. A plain set is enough: it only changes in the event loop,
# which runs one piece of code at a time.
MAX_AT_ONCE = 4
_uploading: set[int] = set()


async def picture_bytes(request: Request, user_id: int = Depends(may_upload)) -> AsyncIterator[bytes]:
    """The raw body; BodyLimitMiddleware caps its size while reading. The
    place is given back when the request is finished, not when it is read."""
    if user_id in _uploading or len(_uploading) >= MAX_AT_ONCE:
        raise ApiError(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The server is busy. Please try again in a moment.",
            "busy",
            {"Retry-After": "5"},
        )
    _uploading.add(user_id)
    try:
        try:
            async with asyncio.timeout(UPLOAD_SECONDS):
                data = await request.body()
        except TimeoutError as error:
            raise HTTPException(
                status.HTTP_408_REQUEST_TIMEOUT, "The upload took too long. Please try again."
            ) from error
        yield data
    finally:
        _uploading.discard(user_id)


def set_picture(db: Session, user_id: int, name: str | None) -> tuple[User, str | None]:
    """Point the account at a new picture; returns the replaced one. The row
    lock makes two simultaneous uploads take turns, so none is orphaned."""
    user = db.scalar(select(User).where(User.id == user_id).with_for_update().execution_options(populate_existing=True))
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    old, user.avatar_key = user.avatar_key, name
    db.commit()
    return user, old


@router.put("/me/avatar", response_model=UserOut)
def upload_avatar(
    data: bytes = Depends(picture_bytes),
    user: User = Depends(get_current_user),
    storage: Storage = Depends(require_uploads),
    db: Session = Depends(get_db),
):
    """Replace your profile picture. The body is the image file itself."""
    user_id = user.id
    db.commit()  # no connection held below
    picture = images.make_avatar(data)
    name = new_avatar_name()
    try:
        storage.put(name, picture, "image/webp")
    except Exception as error:
        raise ApiError(
            status.HTTP_503_SERVICE_UNAVAILABLE, "The picture couldn't be stored. Please try again.", "storage_down"
        ) from error
    try:
        user, old = set_picture(db, user_id, name)
    except Exception:
        delete_quietly(storage, name)  # nothing points to it
        raise
    delete_quietly(storage, old)
    return user


@router.delete("/me/avatar", response_model=UserOut)
def remove_avatar(
    user: User = Depends(get_current_user),
    storage: Storage | None = Depends(get_storage),
    db: Session = Depends(get_db),
):
    user, old = set_picture(db, user.id, None)
    delete_quietly(storage, old)
    return user


@router.get("/media/avatars/{name}")
def avatar(name: str, storage: Storage | None = Depends(get_storage)):
    """The picture itself. Public like the name next to it; names can't be
    guessed. A new picture has a new name, so it shows at once; a deleted one
    can stay in a browser's cache for up to a day."""
    data = storage.get(name) if storage and AVATAR_NAME.fullmatch(name) else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture")
    return Response(
        data,
        media_type="image/webp",
        headers={
            "Cache-Control": "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'",
        },
    )
