"""Where uploaded files live: object storage, not the server's disk.

Render wipes its disk on every deploy, so production uses an S3-compatible
bucket (Neon Object Storage). Development writes to a folder. The rest of
the app only sees put / get / delete.

Every picture view is a request to us, so the bucket's answers are kept in a
small cache, and a bucket that is down is left alone (app/breaker.py).

Names are made here, never taken from the upload, and get() accepts nothing
that doesn't look like one: "../../.env" can't be asked for.
"""

import logging
import re
import secrets
import threading
import time
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from sqlalchemy.orm import Session

from app import jobs
from app.breaker import Breaker
from app.cache import TTLCache
from app.config import settings
from app.tracing import span

log = logging.getLogger("reelmind.storage")

AVATAR_NAME = re.compile(r"[A-Za-z0-9_-]{32}\.webp")
MAX_CACHED_PICTURE = 64 * 1024  # ours are 10-30 KB
CACHE_ITEMS, CACHE_BYTES = 200, 5 * 1024 * 1024
# A picture deleted through another copy of the API is served at most this long.
KEEP_SECONDS = 60 * 60
MISSING_SECONDS = 60
READS_AT_ONCE = 4  # threads that may wait for the bucket at the same time
READ_WAIT_SECONDS = 0.5


class StorageDown(Exception):
    """The store can't be asked right now (not the same as "no such file")."""


class StorageBusy(StorageDown):
    pass


def new_avatar_name() -> str:
    return f"{secrets.token_urlsafe(24)}.webp"  # 24 bytes = 32 characters, unguessable


class Storage(Protocol):
    def put(self, name: str, data: bytes, content_type: str) -> None: ...
    def get(self, name: str) -> bytes | None: ...
    def delete(self, name: str) -> None: ...


class LocalStorage:
    def __init__(self, folder: str) -> None:
        self.folder = Path(folder).resolve()

    def put(self, name: str, data: bytes, content_type: str) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        (self.folder / name).write_bytes(data)

    def get(self, name: str) -> bytes | None:
        try:
            return (self.folder / name).read_bytes()
        except FileNotFoundError:
            return None

    def delete(self, name: str) -> None:
        (self.folder / name).unlink(missing_ok=True)


class PictureCache:
    """Recently served pictures, bounded in number and in bytes."""

    def __init__(self, max_items: int = CACHE_ITEMS, max_bytes: int = CACHE_BYTES, clock=time.monotonic) -> None:
        self.max_items, self.max_bytes = max_items, max_bytes
        self.size = 0
        self._clock = clock
        self._items: OrderedDict[str, tuple[float, bytes]] = OrderedDict()  # name -> (until, bytes)
        self._lock = threading.Lock()

    def __len__(self) -> int:
        return len(self._items)

    def get(self, name: str) -> bytes | None:
        with self._lock:
            until, data = self._items.get(name, (0.0, None))
            if data is None or until <= self._clock():
                self._drop(name)
                return None
            self._items.move_to_end(name)
            return data

    def put(self, name: str, data: bytes) -> None:
        if len(data) > min(MAX_CACHED_PICTURE, self.max_bytes):
            return
        with self._lock:
            self._drop(name)
            self._items[name] = (self._clock() + KEEP_SECONDS, data)
            self.size += len(data)
            while len(self._items) > self.max_items or self.size > self.max_bytes:
                self._drop(next(iter(self._items)))

    def drop(self, name: str) -> None:
        with self._lock:
            self._drop(name)

    def _drop(self, name: str) -> None:
        self.size -= len(self._items.pop(name, (0.0, b""))[1])


class S3Storage:
    def __init__(self) -> None:
        # Imported here: boto3 is large, and only production needs it.
        import boto3
        from botocore.config import Config

        self._bucket = settings.s3_bucket
        self._s3 = boto3.client(
            "s3",
            endpoint_url=settings.aws_endpoint_url_s3,
            region_name=settings.aws_region,
            aws_access_key_id=settings.aws_access_key_id,
            aws_secret_access_key=settings.aws_secret_access_key,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},  # Neon requires it
                # AWS's newest extra checksums: not every compatible store knows them.
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
                connect_timeout=3,
                read_timeout=5,
                retries={"total_max_attempts": 2},
            ),
        )

        self._breaker = Breaker(cooldown=30, name="Picture storage")
        self._cache = PictureCache()
        # Apart from the pictures, so made-up names can't push them out.
        self._missing = TTLCache(1000)
        self._reads = threading.BoundedSemaphore(READS_AT_ONCE)
        self._changes = 0  # a read that overlapped a change isn't kept

    def _ask(self, request):
        """One call to the bucket; its outcome is what the breaker learns."""
        try:
            with span("picture storage"):
                result = request()
        except self._s3.exceptions.NoSuchKey:
            self._breaker.success()  # it answered
            raise
        except Exception as error:  # boto3 has many kinds; all mean "not now"
            self._breaker.failure()
            log.warning("picture storage failed: %s", type(error).__name__)
            raise StorageDown from error
        self._breaker.success()
        return result

    def _forget(self, name: str) -> None:
        self._changes += 1
        self._cache.drop(name)
        self._missing.discard(name)

    def put(self, name: str, data: bytes, content_type: str) -> None:
        if not self._breaker.allow():
            raise StorageDown
        self._forget(name)
        self._ask(
            lambda: self._s3.put_object(Bucket=self._bucket, Key=f"avatars/{name}", Body=data, ContentType=content_type)
        )
        self._cache.put(name, data)

    def get(self, name: str) -> bytes | None:
        data = self._cache.get(name)
        if data is not None:
            return data
        if name in self._missing:
            return None
        # A short wait only: a slow bucket must not collect all our threads.
        if not self._reads.acquire(timeout=READ_WAIT_SECONDS):
            raise StorageBusy
        try:
            if not self._breaker.allow():
                raise StorageDown
            changes = self._changes
            try:
                data = self._ask(lambda: self._s3.get_object(Bucket=self._bucket, Key=f"avatars/{name}")["Body"].read())
            except self._s3.exceptions.NoSuchKey:
                data = None
        finally:
            self._reads.release()
        if changes == self._changes:
            if data is None:
                self._missing.add(name, MISSING_SECONDS)
            else:
                self._cache.put(name, data)
        return data

    def delete(self, name: str) -> None:
        # Always tried, breaker or not: skipping it would leave the picture of
        # a deleted account in the bucket.
        self._forget(name)
        try:
            self._ask(lambda: self._s3.delete_object(Bucket=self._bucket, Key=f"avatars/{name}"))
        finally:
            self._forget(name)  # a read may have put it back meanwhile


@lru_cache
def _configured() -> Storage | None:
    if settings.storage_backend == "s3":
        return S3Storage()
    if settings.storage_backend == "local":
        return LocalStorage(settings.storage_local_dir)
    return None


def get_storage() -> Storage | None:
    """FastAPI dependency: None when uploads aren't configured."""
    return _configured()


@jobs.handler("delete_file", never_give_up=True)
def _delete_file(_db: Session, payload: dict) -> None:
    """A picture nobody uses any more. As a job, so that it goes even if the
    store is down just then: it may belong to somebody who left."""
    storage = get_storage()
    if storage is not None:
        storage.delete(payload["name"])


def delete_quietly(storage: Storage | None, name: str | None) -> None:
    """Remove a file nothing points to any more. If the store is down, an
    unused file is left behind: harmless, and not the user's problem."""
    if storage is None or not name:
        return
    try:
        storage.delete(name)
    except Exception:
        log.exception("could not delete a stored file")
