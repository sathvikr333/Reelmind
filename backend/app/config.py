from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")

    database_url: str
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


settings = Settings()
