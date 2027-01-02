"""One shape for every error the API returns.

    {"detail": "text a person can read", "code": "...", "errors": [...], "request_id": "..."}

`detail` is ALWAYS a string (FastAPI's own validation errors are a list,
which clients then have to special-case). `code` appears when a client needs
to react to one particular error; `errors` lists the bad fields of a 422;
`request_id` is in the body of 422s and 5xxs, and in the X-Request-ID header
of every response: quote it to find the matching log lines.
"""

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DataError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeout
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import error_tracking
from app.observability import current_request_id

log = logging.getLogger("reelmind.errors")


class ApiError(HTTPException):
    """An HTTPException with a machine-readable code."""

    def __init__(self, status_code: int, detail: str, code: str, headers: dict[str, str] | None = None) -> None:
        super().__init__(status_code, detail, headers)
        self.code = code


async def _http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    body = {"detail": exc.detail}
    if isinstance(exc, ApiError):
        body["code"] = exc.code
    return JSONResponse(body, exc.status_code, headers=exc.headers)


async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Only the field and the reason. The rejected INPUT is left out on
    # purpose: it could be a password.
    errors = [
        {"field": ".".join(str(p) for p in e["loc"][1:]) or str(e["loc"][0]), "message": e["msg"]} for e in exc.errors()
    ]
    first = errors[0] if errors else {"field": "", "message": "Invalid request"}
    detail = f"{first['field']}: {first['message']}" if first["field"] else first["message"]
    return JSONResponse({"detail": detail, "errors": errors, "request_id": current_request_id()}, 422)


async def _bad_value(_: Request, exc: DataError) -> JSONResponse:
    # Values Postgres can't store: an id beyond 2^31, a NUL character...
    log.info("value refused by the database: %s", type(exc.orig).__name__)
    return JSONResponse({"detail": "That value isn't valid.", "request_id": current_request_id()}, 422)


async def _database_unavailable(_: Request, exc: Exception) -> JSONResponse:
    # Every pooled connection busy, Neon waking up, or a statement timeout.
    log.error("database unavailable: %s", type(exc).__name__, exc_info=exc)
    error_tracking.report(exc, request_id=current_request_id())
    return JSONResponse(
        {"detail": "The server is busy. Please try again in a moment.", "request_id": current_request_id()},
        503,
        headers={"Retry-After": "5"},
    )


def install(app: FastAPI) -> None:
    # The Starlette class: it also covers "no such URL" and "wrong method".
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(DataError, _bad_value)
    app.add_exception_handler(PoolTimeout, _database_unavailable)
    app.add_exception_handler(OperationalError, _database_unavailable)
