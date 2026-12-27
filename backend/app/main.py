from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.routers import auth, diary, me, movies, ratings, reviews, users

app = FastAPI(
    title="ReelMind API",
    description="Backend API for the ReelMind movie site.",
    version="0.2.0",
)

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
)

# Each router holds one area's endpoints; main.py only plugs them in.
app.include_router(movies.router)
app.include_router(auth.router)
app.include_router(me.router)
app.include_router(ratings.router)
app.include_router(reviews.router)
# After auth: its GET /users/me must match before GET /users/{username}.
app.include_router(users.router)
app.include_router(diary.router)


@app.api_route("/ping", methods=["GET", "HEAD"])
def ping():
    """Liveness only: answers without touching the database.

    Uptime monitors and Render's health check call this every few minutes to
    keep the free API awake. If they hit /health instead, every call would
    also wake Neon (which pauses after 5 idle minutes) and use up its free
    compute hours around the clock.
    """
    return {"status": "ok"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    """Readiness: checks that the API is up AND can reach Postgres."""
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
