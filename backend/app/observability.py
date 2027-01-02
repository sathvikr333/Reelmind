"""Logs you can search, and a request id that ties them together.

Every request gets an id (X-Request-ID). It is stored in a ContextVar, so
every log line written while handling that request carries it, without
passing it through every function. Production logs are one JSON object per
line (LOG_FORMAT=json), which log tools can filter; locally they are text.

What is never logged: bodies, cookies, Authorization headers, query strings.
As a second safety net, a filter masks anything that looks like a token or
an email address before a line is written.
"""

import json
import logging
import re
import time
import uuid
from contextlib import nullcontext
from contextvars import ContextVar
from datetime import UTC, datetime

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import error_tracking, metrics, tracing

_request_id: ContextVar[str | None] = ContextVar("request_id", default=None)

access_log = logging.getLogger("reelmind.access")
security_log = logging.getLogger("reelmind.security")

_SECRETS = re.compile(
    r"(?i)(bearer\s+)[\w\-.~+/]+=*"  # Authorization values
    r"|eyJ[\w-]+\.[\w-]+\.[\w-]+"  # JWTs
    r"|(://[^:/\s]+:)[^@\s]+(@)"  # passwords inside URLs
)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def current_request_id() -> str | None:
    return _request_id.get()


def redact(text: str) -> str:
    text = _SECRETS.sub(lambda m: f"{m.group(1) or m.group(2) or ''}[redacted]{m.group(3) or ''}", text)
    return _EMAIL.sub("[email]", text)


class _Formatter(logging.Formatter):
    def __init__(self, as_json: bool) -> None:
        super().__init__("%(asctime)s %(levelname)-7s %(name)s %(message)s")
        self.as_json = as_json

    def format(self, record: logging.LogRecord) -> str:
        fields = getattr(record, "fields", {})
        if not self.as_json:
            extra = " ".join(f"{k}={v}" for k, v in fields.items())
            return redact(f"{super().format(record)} {extra}".rstrip())
        entry = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
            **fields,
        }
        if request_id := current_request_id():
            entry["request_id"] = request_id
        if trace_id := tracing.trace_id():
            entry["trace_id"] = trace_id  # finds this request in the tracing service
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        return redact(json.dumps(entry, default=str))


def configure_logging(level: str, log_format: str) -> None:
    logger = logging.getLogger("reelmind")
    logger.setLevel(level.upper())
    if not logger.handlers:
        logger.addHandler(logging.StreamHandler())
    logger.handlers[0].setFormatter(_Formatter(log_format == "json"))


def security_event(event: str, *, level: int = logging.INFO, **fields) -> None:
    """One line per security-relevant event (failed login, token reuse...).
    Pass ids, never emails, tokens or passwords."""
    security_log.log(level, event, extra={"fields": {"event": event, **fields}})


def _log_request(method: str, route: str | None, status: int, seconds: float) -> None:
    access_log.log(
        logging.ERROR if status >= 500 else logging.INFO,
        "request",
        extra={
            "fields": {
                "method": method,
                "route": route or "(no route)",
                "status": status,
                "ms": round(seconds * 1000, 1),
            }
        },
    )


class RequestContextMiddleware:
    """Request id, one access line per request, and a clean 500.

    Plain ASGI rather than BaseHTTPMiddleware: less overhead, and the
    ContextVar set here is visible in the route."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        # Always our own id: a client-supplied one could forge log entries.
        request_id = uuid.uuid4().hex
        token = _request_id.set(request_id)
        started = time.perf_counter()
        status = 500
        response_started = False

        async def send_with_id(message: Message) -> None:
            nonlocal status, response_started
            if message["type"] == "http.response.start":
                status, response_started = message["status"], True
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                # The website's CDN (Vercel) may keep an answer that allows it.
                # Most are about one person, so the default is a clear no;
                # app/routers/movies.py says yes for the public lists.
                headers.setdefault("Cache-Control", "no-store")
            await send(message)

        # The name is filled in at the end: the route isn't known yet.
        with nullcontext() if scope["path"] == "/ping" else tracing.span("request") as trace:
            try:
                await self._answer(scope, receive, send_with_id, request_id, lambda: response_started)
            finally:
                # The route's TEMPLATE (/movies/{movie_id}), so logs group well.
                route = getattr(scope.get("route"), "path", None)
                seconds = time.perf_counter() - started
                if trace is not None:
                    trace.update_name(f"{scope['method']} {route or '(no route)'}")
                    trace.set_attributes(
                        {
                            "http.request.method": scope["method"],
                            "http.route": route or "",
                            "http.response.status_code": status,
                            "reelmind.request_id": request_id,
                        }
                    )
                if route != "/ping":  # the uptime monitor would drown everything else
                    metrics.record(scope["method"], route or "(no route)", status, seconds)
                    _log_request(scope["method"], route, status, seconds)
                _request_id.reset(token)

    async def _answer(self, scope, receive, send_with_id, request_id, has_started) -> None:
        try:
            await self.app(scope, receive, send_with_id)
        except Exception as error:
            logging.getLogger("reelmind.errors").exception("unhandled error")
            error_tracking.report(error, route=getattr(scope.get("route"), "path", None), request_id=request_id)
            if has_started():
                raise
            body = {"detail": "Something went wrong on our side.", "request_id": request_id}
            await JSONResponse(body, 500)(scope, receive, send_with_id)


class _TooLarge(Exception):
    pass


class BodyLimitMiddleware:
    """Refuse huge request bodies before they fill the server's memory.

    Bytes are counted as they arrive: Content-Length is only a hint, and a
    chunked request doesn't send one."""

    def __init__(self, app: ASGIApp, default_limit: int, larger: dict[str, int]) -> None:
        self.app = app
        self.default_limit = default_limit
        self.larger = larger  # exact path -> its own limit (image upload)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self.larger.get(scope["path"], self.default_limit)
        too_large = JSONResponse({"detail": "That request is too large.", "code": "too_large"}, 413)
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            await too_large(scope, receive, send)
            return
        received = 0
        response_started = False

        async def counted() -> Message:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise _TooLarge
            return message

        async def tracked(message: Message) -> None:
            nonlocal response_started
            if received > limit and not response_started:
                return  # the app turned our error into its own answer: replaced below
            response_started = True
            await send(message)

        try:
            await self.app(scope, counted, tracked)
        except _TooLarge:
            if response_started:
                raise
        if received > limit and not response_started:
            await too_large(scope, receive, send)
