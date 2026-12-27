from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url


def require_tls(url: str) -> str:
    """Across the internet the database connection must be encrypted. Left
    out, sslmode means "prefer": anyone in between can refuse encryption and
    read the password. Local servers, and names without a dot (another
    container, the host's private network), are left alone."""
    # Read by SQLAlchemy, which is what connects: another parser could see a
    # different host in an unusual URL (a "#" in the password).
    parsed = make_url(url)
    # The host may also be given after the "?", where it wins.
    hosts = [parsed.host, parsed.query.get("host"), parsed.query.get("hostaddr")]
    # A dot or colon: a name on the internet, IPv4 or IPv6.
    if not any(h and h not in ("127.0.0.1", "::1") and ("." in h or ":" in h) for h in map(str, filter(None, hosts))):
        return url
    mode = parsed.query.get("sslmode")
    if mode in ("require", "verify-ca", "verify-full"):
        return url
    if mode == "disable":
        raise ValueError("DATABASE_URL: sslmode=disable isn't allowed for a database on another computer")
    return parsed.update_query_dict({"sslmode": "require"}).render_as_string(hide_password=False)


class Settings(BaseSettings):
    # extra="ignore": .env may also hold values for scripts, not for the API.
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str

    @field_validator("database_url")
    @classmethod
    def use_psycopg_driver(cls, url: str) -> str:
        # Hosts (Render, Heroku, Supabase...) hand out "postgres://..." or
        # "postgresql://...". SQLAlchemy would pick the psycopg2 driver for
        # those, which isn't installed: name psycopg (v3) explicitly.
        for prefix in ("postgres://", "postgresql://"):
            if url.startswith(prefix):
                url = "postgresql+psycopg://" + url.removeprefix(prefix)
        return require_tls(url)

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

    # --- who is calling (rate limits need the real IP; see ratelimit.client_ip) ---
    # Shared secret the website's proxy adds to every request it forwards.
    # Only a request carrying it may tell us the visitor's IP.
    proxy_secret: str | None = None
    # True where Cloudflare sits in front of the host (Render): it always
    # overwrites CF-Connecting-IP, so a client can't fake that header.
    trust_cloudflare_ip: bool = False

    # Password hashes allowed to run at once. Each needs 64 MB: ten at the
    # same time take more memory than a 512 MB server has.
    password_hash_concurrency: int = Field(2, ge=1)

    log_level: str = "INFO"
    log_format: Literal["text", "json"] = "text"
    docs_enabled: bool = True  # Swagger at /docs; off in production

    # Where the website lives: used to build the links in emails.
    public_url: str = "http://localhost:5173"
    # "off": email features are hidden. "log": print emails (development).
    email_backend: Literal["off", "log", "brevo"] = "off"
    email_from: str | None = None
    brevo_api_key: str | None = None

    # Profile pictures. "local" writes to a folder (development only: hosts
    # like Render wipe their disk on every deploy). "s3" is any S3-compatible
    # store, e.g. Neon Object Storage.
    # "auto": local in development, off in production until "s3" is set up.
    storage_backend: Literal["auto", "off", "local", "s3"] = "auto"
    storage_local_dir: str = "media"
    s3_bucket: str | None = None
    aws_endpoint_url_s3: str | None = None
    aws_region: str | None = None
    aws_access_key_id: str | None = None
    aws_secret_access_key: str | None = None

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]

    @model_validator(mode="after")
    def check_production_rules(self) -> "Settings":
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SAMESITE=none requires COOKIE_SECURE=true (browsers reject it otherwise)")
        if "*" in self.cors_origin_list:
            raise ValueError("CORS_ORIGINS can't be '*': cookies need an explicit list of origins")
        if self.storage_backend == "auto":
            self.storage_backend = "off" if self.cookie_secure else "local"
        if self.email_backend == "brevo" and not (self.brevo_api_key and self.email_from):
            raise ValueError("EMAIL_BACKEND=brevo needs BREVO_API_KEY and EMAIL_FROM")
        if self.email_backend == "log" and self.cookie_secure:
            raise ValueError("EMAIL_BACKEND=log prints reset links: development only")
        if self.storage_backend == "s3" and not (
            self.s3_bucket and self.aws_endpoint_url_s3 and self.aws_access_key_id and self.aws_secret_access_key
        ):
            raise ValueError("STORAGE_BACKEND=s3 needs S3_BUCKET, AWS_ENDPOINT_URL_S3 and the AWS_* credentials")
        if len(self.jwt_secret) < 32:
            # Every token shows its signature: a short secret can be guessed
            # offline, and whoever has it can sign in as anybody.
            raise ValueError("JWT_SECRET must be at least 32 characters")
        if self.proxy_secret is not None and len(self.proxy_secret) < 32:
            raise ValueError("PROXY_SECRET must be at least 32 characters")
        return self


settings = Settings()
