"""Where uploaded files live: object storage, not the server's disk.

Render wipes its disk on every deploy, so production uses an S3-compatible
bucket (Neon Object Storage). Development writes to a folder. The rest of
the app only sees put / get / delete.

Names are made here, never taken from the upload, and get() accepts nothing
that doesn't look like one: "../../.env" can't be asked for.
"""

import logging
import re
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from app.config import settings

log = logging.getLogger("reelmind.storage")

AVATAR_NAME = re.compile(r"[A-Za-z0-9_-]{32}\.webp")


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
                connect_timeout=5,
                read_timeout=10,
                retries={"total_max_attempts": 2},
            ),
        )

    def put(self, name: str, data: bytes, content_type: str) -> None:
        self._s3.put_object(Bucket=self._bucket, Key=f"avatars/{name}", Body=data, ContentType=content_type)

    def get(self, name: str) -> bytes | None:
        try:
            return self._s3.get_object(Bucket=self._bucket, Key=f"avatars/{name}")["Body"].read()
        except self._s3.exceptions.NoSuchKey:
            return None

    def delete(self, name: str) -> None:
        self._s3.delete_object(Bucket=self._bucket, Key=f"avatars/{name}")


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


def delete_quietly(storage: Storage | None, name: str | None) -> None:
    """Remove a file nothing points to any more. If the store is down, an
    unused file is left behind: harmless, and not the user's problem."""
    if storage is None or not name:
        return
    try:
        storage.delete(name)
    except Exception:
        log.exception("could not delete a stored file")
