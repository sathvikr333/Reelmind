"""Alembic runs this file for every command (upgrade, downgrade, revision...).

Two ReelMind-specific changes from the generated template:
1. The database URL comes from app.config (your .env), not alembic.ini,
   so the password is never written into a committed file.
2. target_metadata = Base.metadata, so `alembic revision --autogenerate`
   can compare your models against the real database and write the diff.
"""

from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine, pool

import app.models  # noqa: F401  (importing registers every model on Base.metadata)
from app import rls
from app.config import settings
from app.database import Base

config = context.config

if config.config_file_name is not None:
    # Otherwise the app's own loggers go silent when tests run migrations.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """`alembic upgrade --sql`: print the SQL instead of running it."""
    context.configure(
        url=settings.database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Normal mode: connect to the database and apply migrations."""
    # The tests hand us their own connection (to reelmind_test), so the same
    # migrations build the test database; otherwise connect via .env.
    given = config.attributes.get("connection")
    if given is not None:
        context.configure(connection=given, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()
            rls.prepare(given)
        return

    connectable = create_engine(settings.database_url, poolclass=pool.NullPool)

    with connectable.connect() as connection:
        # A migration that needs a lock on a busy table gives up after 5 s
        # instead of waiting: while it waits, every later query on that table
        # queues behind it and the site stops. Run the migration again later.
        connection.exec_driver_sql("SET lock_timeout = '5s'")
        connection.commit()  # keep the setting; let Alembic start its own transaction
        context.configure(connection=connection, target_metadata=target_metadata)

        with context.begin_transaction():
            context.run_migrations()
            rls.prepare(connection)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
