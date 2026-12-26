from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")

    database_url: str

    # Only the TMDB seed script needs this, so the API can start without it.
    # Sent as a header (Authorization: Bearer ...), never in a URL.
    tmdb_read_token: str | None = None


settings = Settings()
