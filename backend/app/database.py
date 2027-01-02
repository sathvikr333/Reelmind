from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

# 1. ENGINE: one for the whole app. It keeps a pool of open connections to
#    Postgres and reuses them, because opening a new one is slow.
#    pool_pre_ping checks a pooled connection still works before using it.
#    pool_size/max_overflow come from settings (see config.py).
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    # Waiting longer than this for a free connection: answer 503 instead of
    # hanging (app/errors.py). connect_timeout covers Neon waking up.
    pool_timeout=10,
    # Error messages normally quote the values: password hashes must not reach the logs.
    hide_parameters=True,
    connect_args={"connect_timeout": 15},
)


@event.listens_for(engine, "connect")
def set_timeouts(connection, _record) -> None:
    """No single query, lock wait or forgotten transaction may hold one of
    our few connections for long. Set per connection, for the API only."""
    autocommit, connection.autocommit = connection.autocommit, True
    with connection.cursor() as cursor:
        cursor.execute("SET statement_timeout = '15s'")
        cursor.execute("SET lock_timeout = '5s'")
        cursor.execute("SET idle_in_transaction_session_timeout = '60s'")
    connection.autocommit = autocommit


# 2. SESSION FACTORY: calling SessionLocal() makes a new session
#    (one unit of work: the changes you make are sent together on commit()).
SessionLocal = sessionmaker(bind=engine, autoflush=False)


# 3. BASE: every model (User, Movie, ...) inherits from this. It is how
#    SQLAlchemy (and later Alembic) finds all your tables.
class Base(DeclarativeBase):
    pass


# 4. Per-request session for FastAPI routes: Depends(get_db).
def get_db():
    from app import rls  # here: rls needs get_db

    db = SessionLocal()
    rls.act_as(db)  # a guest, until we know who it is (app/deps.py)
    try:
        yield db
    finally:
        db.close()
