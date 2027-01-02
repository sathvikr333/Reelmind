"""Your settings and profile picture."""

import asyncio
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session
from sqlalchemy.sql import cast

from app import flags, images, mailer, ratelimit, two_factor
from app.config import settings
from app.database import get_db
from app.deps import get_current_user, get_optional_user
from app.errors import ApiError
from app.jobs import Queue, get_queue
from app.models import User
from app.schemas import Features, Preferences, PreferencesEdit, PrivacyEdit, PrivacySettings, SettingsOut, UserOut
from app.storage import (
    AVATAR_NAME,
    Storage,
    StorageBusy,
    StorageDown,
    delete_quietly,
    get_storage,
    new_avatar_name,
)

router = APIRouter(tags=["settings"])

UPLOAD_SECONDS = 30
UPLOADS = ratelimit.Limit("avatar:user", 20, 60 * 60)


def storage_down(detail: str) -> ApiError:
    return ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, detail, "storage_down", {"Retry-After": "30"})


@router.get("/features", response_model=Features)
def features(
    storage: Storage | None = Depends(get_storage),
    user: User | None = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    on = {name: flags.is_on(db, name, user) for name in flags.FLAGS}
    return Features(
        email=mailer.enabled(),
        avatars=storage is not None and on["uploads"],
        two_factor=two_factor.available() and on["two_factor"],
        sign_up=on["sign_up"],
        groups=on["groups"],
        reviews=on["reviews"],
        environment=settings.environment,
    )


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


def set_picture(db: Session, queue: Queue, user_id: int, name: str | None) -> User:
    """Point the account at a new picture and have the old one deleted. The row
    lock makes two simultaneous uploads take turns, so none is orphaned."""
    user = db.scalar(select(User).where(User.id == user_id).with_for_update().execution_options(populate_existing=True))
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    old, user.avatar_key = user.avatar_key, name
    if old:
        queue.add("delete_file", name=old)
    db.commit()
    return user


@router.put("/me/avatar", response_model=UserOut, dependencies=[Depends(flags.require("uploads"))])
def upload_avatar(
    data: bytes = Depends(picture_bytes),
    user: User = Depends(get_current_user),
    storage: Storage = Depends(require_uploads),
    queue: Queue = Depends(get_queue),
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
        raise storage_down("The picture couldn't be stored. Please try again.") from error
    try:
        user = set_picture(db, queue, user_id, name)
    except Exception:
        delete_quietly(storage, name)  # nothing points to it
        raise
    return user


@router.delete("/me/avatar", response_model=UserOut)
def remove_avatar(
    user: User = Depends(get_current_user),
    queue: Queue = Depends(get_queue),
    db: Session = Depends(get_db),
):
    return set_picture(db, queue, user.id, None)


@router.get("/media/avatars/{name}")
def avatar(name: str, storage: Storage | None = Depends(get_storage)):
    """The picture itself. Public like the name next to it; names can't be
    guessed. A new picture has a new name, so it shows at once; a deleted one
    can stay in a browser's cache for up to a day."""
    try:
        data = storage.get(name) if storage and AVATAR_NAME.fullmatch(name) else None
    except StorageBusy as error:
        raise ApiError(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The server is busy. Please try again in a moment.",
            "busy",
            {"Retry-After": "2"},
        ) from error
    except StorageDown as error:
        raise storage_down("Pictures aren't available right now. Please try again shortly.") from error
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
