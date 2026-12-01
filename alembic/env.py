from __future__ import annotations

import os
import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from pgvector.sqlalchemy import Vector
from sqlalchemy import engine_from_config, pool

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.models import Base  # noqa: E402

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_url() -> str:
    url = config.get_main_option("sqlalchemy.url")
    if url:
        return url
    return get_settings().database_url


def render_item(type_, obj, autogen_context):
    if type_ == "type" and isinstance(obj, Vector):
        if obj.dim is not None:
            return f"pgvector.sqlalchemy.Vector({obj.dim})"
        return "pgvector.sqlalchemy.Vector()"
    return False


def _ensure_pre_migration_safety() -> None:
    # Enforce pre-migration backup even if user invokes `alembic upgrade` directly
    if context.is_offline_mode():
        return
    if config.attributes.get("pre_migration_backup_verified"):
        return
    from app.services.backup import create_and_verify_backup

    settings = get_settings()
    db_url = get_url()
    create_and_verify_backup(tier="pre_migration", settings=settings, database_url=db_url, prune=False)


def run_migrations_offline() -> None:
    url = get_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_item=render_item,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    _ensure_pre_migration_safety()
    section = config.get_section(config.config_ini_section, {})
    section["sqlalchemy.url"] = get_url()
    connectable = engine_from_config(
        section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        connection.dialect.ischema_names["vector"] = Vector
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_item=render_item,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
