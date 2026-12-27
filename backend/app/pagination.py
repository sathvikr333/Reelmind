"""Keyset (cursor) pagination helpers, shared by reviews and the diary.

A cursor is the sort key of the last item a client received, e.g.
(created_at, id), packed into an opaque URL-safe string. The next page is
"rows that sort after this key", which an index finds in one step. Clients
must treat the cursor as a black box: we can change its contents any time.
"""

import base64
import binascii
from datetime import date, datetime

from fastapi import HTTPException, status

SEP = "|"


def encode(*parts: date | datetime | int) -> str:
    raw = SEP.join(p.isoformat() if isinstance(p, (date, datetime)) else str(p) for p in parts)
    return base64.urlsafe_b64encode(raw.encode()).decode()


def decode(cursor: str, *types: type) -> tuple:
    """Unpack a cursor into values of the given types (datetime, date, int);
    a cursor that doesn't fit is a 400, never a 500."""
    try:
        parts = base64.urlsafe_b64decode(cursor.encode()).decode().split(SEP)
        if len(parts) != len(types):
            raise ValueError("wrong number of parts")
        values = tuple(t.fromisoformat(p) if t in (date, datetime) else t(p) for t, p in zip(types, parts, strict=True))
        if any(isinstance(v, int) and not 0 <= v < 2**63 for v in values):
            raise ValueError("id out of range")
        return values
    except (ValueError, binascii.Error, UnicodeDecodeError):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid cursor")
