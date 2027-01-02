"""Unexpected errors, collected in one place (Sentry, or anything that speaks
its protocol, such as GlitchTip).

Off until SENTRY_DSN is set; the errors are then only in the logs. Everything
Sentry would collect by itself is switched off, because it includes request
bodies, cookies and the values of variables. We send exactly: the error's
type, a masked first line of its message, the stack (files and lines), the
route's template, the request id, the environment and the commit.

Errors in the visitor's browser arrive at POST /client-errors and go the same
way. The website needs no Sentry code of its own, and ad blockers, which stop
requests to Sentry, don't hide its errors from us.
"""

import logging
import re

from sqlalchemy.exc import SQLAlchemyError

from app.config import settings

log = logging.getLogger("reelmind.errors")
_on = False


def _mask(text: str) -> str:
    from app.observability import redact

    first = (text or "").strip().splitlines()
    return redact(first[0])[:500] if first else ""


def _clean(event: dict, hint: dict) -> dict:
    """The last thing that happens before an event leaves."""
    error = (hint.get("exc_info") or (None, None, None))[1]
    for part in (event.get("exception") or {}).get("values") or []:
        # "Key (email)=(...) already exists": the database quotes values.
        from_database = isinstance(error, SQLAlchemyError) or (part.get("module") or "").startswith("psycopg")
        part["value"] = "(not shown: may quote data)" if from_database else _mask(part.get("value") or "")
        for frame in (part.get("stacktrace") or {}).get("frames") or []:
            frame.pop("vars", None)
    for unwanted in ("request", "user", "server_name", "breadcrumbs", "extra", "modules"):
        event.pop(unwanted, None)
    return event


def setup() -> None:
    global _on
    if not settings.sentry_dsn:
        return
    try:
        import sentry_sdk

        sentry_sdk.init(
            dsn=settings.sentry_dsn,
            environment=settings.environment,
            release=settings.render_git_commit,
            default_integrations=False,
            auto_enabling_integrations=False,
            # Its default is to collect all of these.
            data_collection={
                "user_info": False,
                "http_bodies": [],
                "database_query_data": False,
                "stack_frame_variables": False,
            },
            max_request_body_size="never",
            auto_session_tracking=False,
            max_breadcrumbs=0,
            traces_sample_rate=None,  # app/tracing.py does that
            before_send=_clean,
        )
        _on = True
    except Exception as error:  # a mistyped address must not stop the API
        log.error("SENTRY_DSN can't be used: %s", type(error).__name__)


def shutdown() -> None:
    if _on:
        import sentry_sdk

        sentry_sdk.flush(timeout=3)


def _send(event_or_error, tags: dict) -> None:
    import sentry_sdk

    with sentry_sdk.new_scope() as scope:
        for name, value in tags.items():
            if value:
                scope.set_tag(name, str(value)[:200])
        if isinstance(event_or_error, dict):
            sentry_sdk.capture_event(event_or_error)
        else:
            sentry_sdk.capture_exception(event_or_error)


def report(error: BaseException, **tags) -> None:
    """Never raises: reporting an error must not cause one."""
    if not _on:
        return
    try:
        _send(error, {"side": "api", **tags})
    except Exception:
        log.warning("an error couldn't be reported")


# "at name (https://site/assets/x.js:1:234)" in Chrome, "name@https://...:1:234" elsewhere.
_FRAME = re.compile(
    r"^\s*(?:at\s+)?(?:(?P<name>[^\s@(]+)\s*[@(]|\()?(?P<file>https?://[^\s)]+?):(?P<line>\d+):(?P<column>\d+)\)?\s*$"
)


def browser_frames(stack: str) -> list[dict]:
    """Sentry wants the innermost call last. Addresses lose their host and query."""
    frames = []
    for line in stack.splitlines()[:50]:
        if found := _FRAME.match(line):
            path = re.sub(r"^https?://[^/]+|[?#].*$", "", found["file"])
            frames.append(
                {
                    "function": (found["name"] or "?")[:100],
                    "filename": path[:200],
                    "lineno": int(found["line"][:9]),
                    "colno": int(found["column"][:9]),
                    "in_app": path.startswith("/assets/"),
                }
            )
    return frames[::-1]


def report_browser(kind: str, message: str, stack: str, **tags) -> None:
    if not _on:
        return
    value = {"type": kind, "value": message}
    if frames := browser_frames(stack):
        value["stacktrace"] = {"frames": frames}
    try:
        _send(
            {"level": "error", "platform": "javascript", "exception": {"values": [value]}}, {"side": "website", **tags}
        )
    except Exception:
        log.warning("a website error couldn't be reported")
