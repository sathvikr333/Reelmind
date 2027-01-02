"""Switching a feature off (or on, for some people) without a deploy.

    python -m scripts.flags                      # show them all
    python -m scripts.flags groups off
    python -m scripts.flags new_thing on --percent 10 --user alice

FLAGS lists every flag and what applies until somebody changes it. A change
is a row in `feature_flags`; each server reads the table again after 30
seconds. If it can't, what it knew last stays in force.

A flag is checked HERE, on the server: routes use Depends(require("...")).
The website hides what GET /features says is off, but that is only manners.

Adding one: a line in FLAGS and a `require`. Take both out again once the
feature is there to stay, or the code fills up with dead branches.
"""

import hashlib
import logging
import threading
import time
from dataclasses import dataclass, field

from fastapi import Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_optional_user
from app.errors import ApiError
from app.models import FeatureFlag, User

log = logging.getLogger("reelmind.flags")


@dataclass(frozen=True)
class State:
    enabled: bool = True
    percent: int = 100  # of the members; a guest only gets it at 100
    user_ids: frozenset[int] = field(default_factory=frozenset)  # these always, while it is on


# Reasons to switch these off in a hurry: abuse, a bug, or a full bucket.
FLAGS: dict[str, State] = {
    "sign_up": State(),
    "groups": State(),
    "reviews": State(),  # writing them; reading stays
    "uploads": State(),
    "two_factor": State(),  # setting it up; whoever has it still signs in with it
}

KEEP_SECONDS = 30
clock = time.monotonic  # tests replace it
_lock = threading.Lock()
_known: dict[str, State] = dict(FLAGS)
_read_at: float | None = None


def reset() -> None:
    global _known, _read_at
    _known, _read_at = dict(FLAGS), None


def _states(db: Session) -> dict[str, State]:
    global _known, _read_at
    with _lock:
        if _read_at is not None and clock() - _read_at < KEEP_SECONDS:
            return _known
        _read_at = clock()  # the others keep using what we knew meanwhile
    try:
        rows = db.scalars(select(FeatureFlag)).all()
    except Exception as error:
        db.rollback()
        log.error("couldn't read the feature flags: %s", type(error).__name__)
        return _known
    changed = {r.name: State(r.enabled, r.percent, frozenset(r.user_ids)) for r in rows if r.name in FLAGS}
    _known = {**FLAGS, **changed}
    return _known


def _bucket(name: str, user_id: int) -> int:
    """0-99, always the same for one person and flag. The name is part of it,
    so it isn't the same people who get every new thing first."""
    return int.from_bytes(hashlib.sha256(f"{name}:{user_id}".encode()).digest()[:4], "big") % 100


def is_on(db: Session, name: str, user: User | None = None) -> bool:
    state = _states(db)[name]
    if not state.enabled:
        return False
    if state.percent >= 100:
        return True
    return user is not None and (user.id in state.user_ids or _bucket(name, user.id) < state.percent)


def require(name: str):
    """A dependency that refuses the request while the feature is off."""
    if name not in FLAGS:  # a typo should fail at start
        raise KeyError(name)

    def check(db: Session = Depends(get_db), user: User | None = Depends(get_optional_user)) -> None:
        if not is_on(db, name, user):
            raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "This is switched off at the moment.", "feature_off")

    return check
