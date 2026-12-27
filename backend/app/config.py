from typing import Literal

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")

    database_url: str

    @field_validator("database_url")
    @classmethod
    def use_psycopg_driver(cls, url: str) -> str:
        # Hosts (Render, Heroku, Supabase...) hand out "postgres://..." or
        # "postgresql://...". SQLAlchemy would pick the psycopg2 driver for
        # those, which isn't installed: name psycopg (v3) explicitly.
        for prefix in ("postgres://", "postgresql://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url.removeprefix(prefix)
        return url

    # Connections each API process keeps open to Postgres. Postgres allows
    # ~100 in total by default, so processes x (pool + overflow) must stay
    # under that (or put PgBouncer in front). Sync routes run in a thread
    # pool of 40, so a request may wait briefly for a free connection.
    db_pool_size: int = 10
    db_max_overflow: int = 10  # extra connections allowed during bursts

    # Optional: without it the API serves only films already in the database
    # (no TMDB search fallback). Sent as a header, never in a URL.
    tmdb_read_token: str | None = None

    # Signs the login tokens. No default on purpose: a missing secret must
    # stop the app, not fall back to a guessable one. Generate a long random
    # value (python -c "import secrets; print(secrets.token_urlsafe(64))").
    jwt_secret: str
    access_token_minutes: int = 15  # short: a stolen access token dies fast
    refresh_token_days: int = 30  # "stay signed in" for a month
    # Secure cookies are only sent over HTTPS. Local dev is plain http, so
    # this is False here and must be True in production.
    cookie_secure: bool = False
    # Lax: the cookie isn't sent on cross-site POSTs, which blocks CSRF.
    # "none" is only for a frontend and API on different sites WITHOUT a
    # proxy; it needs Secure and a CSRF defence. Prefer the proxy (README).
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    # The browser only sends the cookie to URLs under this path. Behind a
    # proxy that serves the API under /api, the browser sees /api/auth/...
    cookie_path: str = "/auth"

    # Comma-separated list of frontend origins allowed to call the API from
    # a browser, e.g. "https://reelmind.vercel.app,http://localhost:5173".
    # With the /api proxy the browser never makes a cross-origin call, so
    # in production this mostly matters for local dev.
    cors_origins: str = "http://localhost:5173"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]

    @model_validator(mode="after")
    def check_production_rules(self) -> "Settings":
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SAMESITE=none requires COOKIE_SECURE=true (browsers reject it otherwise)")
        if "*" in self.cors_origin_list:
            raise ValueError("CORS_ORIGINS can't be '*': cookies need an explicit list of origins")
        return self


settings = Settings()
