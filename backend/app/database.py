from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

# 1. ENGINE: one for the whole app. It keeps a pool of open connections to
#    Postgres and reuses them, because opening a new one is slow.
#    pool_pre_ping checks a pooled connection still works before using it.
engine = create_engine(settings.database_url, pool_pre_ping=True)

# 2. SESSION FACTORY: calling SessionLocal() makes a new session
#    (one unit of work: the changes you make are sent together on commit()).
SessionLocal = sessionmaker(bind=engine, autoflush=False)


# 3. BASE: every model (User, Movie, ...) inherits from this. It is how
#    SQLAlchemy (and later Alembic) finds all your tables.
class Base(DeclarativeBase):
    pass


# 4. Per-request session for FastAPI routes: Depends(get_db).
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
