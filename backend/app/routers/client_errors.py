"""Errors in the visitor's browser, reported by the website (app/error_tracking.py)."""

import logging
import re

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import error_tracking, ratelimit
from app.database import get_db
from app.observability import redact

router = APIRouter(tags=["monitoring"])
log = logging.getLogger("reelmind.website")

PER_VISITOR = ratelimit.Limit("client-error:ip", 20, 60 * 60)
# Anybody can call this. It may fill neither the logs nor the monthly quota.
TOTAL = ratelimit.Limit("client-error:total", 200, 24 * 60 * 60)


class ClientError(BaseModel):
    kind: str = Field("Error", max_length=60, pattern=r"^[A-Za-z][\w.]*$")
    message: str = Field("", max_length=1000)
    stack: str = Field("", max_length=8000)
    # The route's pattern (/u/:username), never the address: that may name a person.
    page: str = Field("", max_length=100, pattern=r"^[\w/:.*?-]*$")
    version: str = Field("", max_length=40, pattern=r"^[\w.-]*$")


def _tidy(text: str, limit: int) -> str:
    """One line, without control characters: nobody may write log lines of their own."""
    return redact(re.sub(r"[\x00-\x1f\x7f\u2028\u2029]+", " ", text)).strip()[:limit]


@router.post("/client-errors", status_code=status.HTTP_204_NO_CONTENT)
def client_error(body: ClientError, request: Request, db: Session = Depends(get_db)):
    """Always 204, also when it is over the limit: the website can't do
    anything about it, and must not report THAT as the next error."""
    allowed = (
        ratelimit.hit(db, PER_VISITOR, ratelimit.client_ip(request)) <= PER_VISITOR.max_hits
        and ratelimit.hit(db, TOTAL, "all") <= TOTAL.max_hits
    )
    db.commit()
    if not allowed:
        return
    message = _tidy(body.message, 500)
    log.warning(
        "website error",
        extra={"fields": {"kind": body.kind, "error": message, "page": body.page, "version": body.version}},
    )
    error_tracking.report_browser(body.kind, message, body.stack, page=body.page, version=body.version)
