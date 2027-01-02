"""Put an ENCRYPTED backup in the private bucket, then delete old ones.

    python -m scripts.store_backup <file.dump.gpg>

Run by .github/workflows/backup.yml. Reads BACKUP_S3_ENDPOINT, _BUCKET,
_REGION, _ACCESS_KEY_ID and _SECRET_ACCESS_KEY from the environment: a bucket
and key of their own, so the key the API uses can't reach the backups.

Refuses a file that isn't encrypted: a backup holds email addresses and
password hashes.
"""

import argparse
import os
from pathlib import Path

from scripts.retention import STAMP, to_delete

PREFIX = "database/"


def bucket_client():
    import boto3
    from botocore.config import Config

    missing = [n for n in ("ENDPOINT", "BUCKET", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY") if not os.environ.get(_env(n))]
    if missing:
        raise SystemExit(f"Not set: {', '.join(map(_env, missing))}")
    return boto3.client(
        "s3",
        endpoint_url=os.environ[_env("ENDPOINT")],
        region_name=os.environ.get(_env("REGION")) or "auto",
        aws_access_key_id=os.environ[_env("ACCESS_KEY_ID")],
        aws_secret_access_key=os.environ[_env("SECRET_ACCESS_KEY")],
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        ),
    )


def _env(name: str) -> str:
    return f"BACKUP_S3_{name}"


def is_encrypted(path: Path) -> bool:
    """gpg output starts with an OpenPGP packet for a symmetric key (tag 3);
    a plain dump starts with the letters PGDMP."""
    with path.open("rb") as file:
        first = file.read(1)
    return first in (b"\x8c", b"\xc3")


def store(path: Path, client, bucket: str) -> list[str]:
    """Upload, check it arrived whole, then delete old ones. Returns their names."""
    if not STAMP.match(path.name) or not path.name.endswith(".gpg") or not is_encrypted(path):
        raise SystemExit("Refusing: that isn't an encrypted ReelMind backup (.dump.gpg).")
    size = path.stat().st_size
    client.upload_file(str(path), bucket, PREFIX + path.name)
    if client.head_object(Bucket=bucket, Key=PREFIX + path.name)["ContentLength"] != size:
        raise SystemExit("The stored backup has a different size than the file. Old backups were kept.")
    names = [
        item["Key"].removeprefix(PREFIX)
        for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=PREFIX)
        for item in page.get("Contents", [])
    ]
    old = to_delete(names)
    for name in old:
        client.delete_object(Bucket=bucket, Key=PREFIX + name)
    print(f"Stored ({size / 1024:.0f} KiB). Backups kept: {len(names) - len(old)}, deleted: {len(old)}.")
    return old


def main() -> None:
    parser = argparse.ArgumentParser(description="Store an encrypted backup in the private bucket.")
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    store(args.file, bucket_client(), os.environ[_env("BUCKET")])


if __name__ == "__main__":
    main()
