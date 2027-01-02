import logging
import secrets
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import emails, error_tracking, errors, housekeeping, jobs, metrics, shared_cache, tracing, undo  # noqa: F401 (emails: registers its jobs)
from app.config import settings
from app.database import engine, get_db
from app.images import MAX_UPLOAD_BYTES
from app.observability import BodyLimitMiddleware, RequestContextMiddleware, configure_logging
from app.routers import (
    account,
    auth,
    client_errors,
    connections,
    diary,
    groups,
    me,
    movies,
    notifications,
    people,
    ratings,
    reviews,
    users,
)
from app.routers import settings as settings_router
from app.routers import two_factor as two_factor_router
from app.throttle import ThrottleMiddleware

configure_logging(settings.log_level, settings.log_format)


log = logging.getLogger("reelmind")


@asynccontextmanager
async def lifespan(_: FastAPI):
    """What runs beside the requests, from start to stop. (Tests use the app
    without it: their jobs run at once, on the test database.)"""
    error_tracking.setup()
    tracing.setup(engine)
    if settings.trust_cloudflare_ip and not settings.proxy_secret:
        # Everybody who comes through the website would then count as a few
        # addresses, and could be locked out together.
        log.warning("PROXY_SECRET is not set: visitors of the website share their rate limits")
    worker = jobs.start_worker(housekeeping.clean)
    yield
    worker.stop()
    tracing.shutdown()
    error_tracking.shutdown()


app = FastAPI(
    lifespan=lifespan,
    title="ReelMind API",
    description="Backend API for the ReelMind movie site.",
    version="0.3.0",
    # Off in production (DOCS_ENABLED=false): no need to hand out a map.
    docs_url="/docs" if settings.docs_enabled else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.docs_enabled else None,
)
errors.install(app)

# Middleware wraps like an onion; the LAST one added is the outermost. So:
# CORS -> request id, logging, clean 500s -> requests per minute -> body size -> routes.
app.add_middleware(BodyLimitMiddleware, default_limit=64 * 1024, larger={"/me/avatar": MAX_UPLOAD_BYTES})
app.add_middleware(ThrottleMiddleware)
app.add_middleware(RequestContextMiddleware)

# CORS: the browser blocks a page on localhost:5173 (the React app) from
# calling an API on localhost:8000 unless the API allows that origin. The
# list comes from CORS_ORIGINS (default: the Vite dev server).
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    # Lets the browser send and receive the refresh-token cookie. Only safe
    # with an explicit origin list (never "*" together with credentials).
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID", "Retry-After", "X-Undo-Id"],
)

# Each router holds one area's endpoints; main.py only plugs them in.
app.include_router(movies.router)
app.include_router(people.router)
app.include_router(auth.router)
app.include_router(account.router)
app.include_router(two_factor_router.router)
app.include_router(me.router)
app.include_router(settings_router.router)
app.include_router(connections.router)
app.include_router(notifications.router)
app.include_router(groups.router)
app.include_router(ratings.router)
app.include_router(reviews.router)
# After auth: its GET /users/me must match before GET /users/{username}.
app.include_router(users.router)
app.include_router(diary.router)
app.include_router(client_errors.router)
app.include_router(undo.router)


@app.api_route("/ping", methods=["GET", "HEAD"])
async def ping():
    """Liveness only: answers without touching the database.

    Uptime monitors and Render's health check call this every few minutes to
    keep the free API awake. If they hit /health instead, every call would
    also wake Neon (which pauses after 5 idle minutes) and use up its free
    compute hours around the clock.

    async: it doesn't need a worker thread, so it answers even when they are
    all busy and the host doesn't restart us for being slow.
    """
    # The commit shows which version is live (scripts/check_release.py).
    commit = settings.render_git_commit
    return {"status": "ok", "commit": commit[:7]} if commit else {"status": "ok"}


@app.get("/metrics", include_in_schema=False)
def read_metrics(request: Request):
    """Response times per route, for a monitoring service (app/metrics.py).
    Without the token it doesn't exist: how busy we are is nobody's business."""
    sent = request.headers.get("authorization", "").encode()
    wanted = f"Bearer {settings.metrics_token}".encode()
    if not settings.metrics_token or not secrets.compare_digest(sent, wanted):
        raise HTTPException(404, "Not Found")
    return PlainTextResponse(metrics.as_text(), media_type="text/plain; version=0.0.4")


@app.get("/health")
def health(db: Session = Depends(get_db)):
    """Readiness: can this server do its work? 503 when Postgres can't be
    reached (app/errors.py). A shared cache that is down is only reported:
    the API works without it, so no load balancer should drop us for it."""
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected", "cache": shared_cache.state()}
