from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")

    database_url: str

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
