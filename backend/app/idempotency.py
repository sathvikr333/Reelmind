"""The same request sent twice must not create two things.

A phone sends "log this watch", the answer gets lost, and it sends it again.
We can't tell that from a real second watch, unless the website says so: it
puts a random id, the same for every try, in the Idempotency-Key header.

The key is saved in the SAME transaction as what it created. So there is
never a key without its result, and two copies arriving at once take turns:
the second waits on the primary key until the first has committed.

Only for routes where a repeat would do harm (a diary entry, a group). The
others are safe already: PUT and DELETE, or a UNIQUE rule in the database.
"""

import hashlib
from collections.abc import Callable
from typing import Annotated
from uuid import UUID

from fastapi import Header, status
from pydantic import BaseModel
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import IdempotencyKey

# Optional: a client that sends none works as before.
Key = Annotated[UUID | None, Header(alias="Idempotency-Key", description="A random UUID, the same on every retry")]


def once(db: Session, user_id: int, key: UUID | None, action: str, body: BaseModel, create: Callable[[], int]) -> int:
    """The id of what create() made, now or the first time this key was used.
    create() must not commit; the caller does. Call it after anything that
    commits on its own, such as a rate limit."""
    if key is None:
        return create()
    request_hash = hashlib.sha256(f"{action}\n{body.model_dump_json()}".encode()).hexdigest()
    new = db.scalar(
        insert(IdempotencyKey)
        .values(user_id=user_id, key=key, request_hash=request_hash)
        .on_conflict_do_nothing()
        .returning(IdempotencyKey.key)
    )
    mine = (IdempotencyKey.user_id == user_id, IdempotencyKey.key == key)
    if new is not None:
        resource_id = create()
        db.execute(update(IdempotencyKey).where(*mine).values(resource_id=resource_id))
        return resource_id
    first = db.execute(select(IdempotencyKey.request_hash, IdempotencyKey.resource_id).where(*mine)).first()
    if first is None or first.request_hash != request_hash:
        # The same key for something else is a mistake in the client: say so
        # instead of answering with the wrong thing.
        raise ApiError(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "This Idempotency-Key was already used for a different request.",
            "idempotency_mismatch",
        )
    return first.resource_id
