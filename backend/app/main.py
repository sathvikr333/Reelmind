from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import errors
from app.config import settings
from app.database import get_db
from app.images import MAX_UPLOAD_BYTES
from app.observability import BodyLimitMiddleware, RequestContextMiddleware, configure_logging
from app.routers import (
    account,
    auth,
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

configure_logging(settings.log_level, settings.log_format)

app = FastAPI(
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
# CORS -> request id, logging, clean 500s -> body size limit -> routes.
app.add_middleware(BodyLimitMiddleware, default_limit=64 * 1024, larger={"/me/avatar": MAX_UPLOAD_BYTES})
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
    expose_headers=["X-Request-ID", "Retry-After"],
)

# Each router holds one area's endpoints; main.py only plugs them in.
app.include_router(movies.router)
app.include_router(people.router)
app.include_router(auth.router)
app.include_router(account.router)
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
    return {"status": "ok"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    """Readiness: checks that the API is up AND can reach Postgres."""
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
