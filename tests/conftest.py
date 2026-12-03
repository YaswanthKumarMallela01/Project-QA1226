from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.db import reset_engine  # noqa: E402
from app.models import Base  # noqa: E402
from app.services.backup import _replace_db_in_url  # noqa: E402
from app.services.gemini_client import set_gemini_provider_override  # noqa: E402
from app.services.mailer import RecordingMailer, set_mailer_override  # noqa: E402

TEST_DB_NAME = "qa1226_test"


def _ensure_test_database() -> str:
    base_url = get_settings().database_url
    # Make sure host is 127.0.0.1 for reliable Windows IPv4 TCP
    base_url = base_url.replace("@localhost:", "@127.0.0.1:")
    admin_url = _replace_db_in_url(base_url, "postgres")
    test_url = _replace_db_in_url(base_url, TEST_DB_NAME)

    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT", future=True)
    try:
        with admin_engine.connect() as conn:
            conn.execute(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = :db AND pid <> pg_backend_pid()"
                ),
                {"db": TEST_DB_NAME},
            )
            conn.execute(text(f'DROP DATABASE IF EXISTS "{TEST_DB_NAME}"'))
            conn.execute(text(f'CREATE DATABASE "{TEST_DB_NAME}"'))
    finally:
        admin_engine.dispose()

    # Run Alembic upgrade head on fresh test DB
    from alembic import command
    from app.services.migrations import get_alembic_config

    cfg = get_alembic_config(test_url)
    cfg.attributes["pre_migration_backup_verified"] = True
    command.upgrade(cfg, "head")
    return test_url


@pytest.fixture(scope="session")
def test_db_url() -> str:
    url = _ensure_test_database()
    os.environ["DATABASE_URL"] = url
    os.environ["APP_ENV"] = "test"
    os.environ["DEV_OTP_CONSOLE"] = "false"
    os.environ["BACKUP_PASSPHRASE"] = "test-passphrase-qa1226-only-for-tests"
    os.environ["BACKUP_CONFIRM_PASSPHRASE_SAVED"] = "true"
    tmp_backup = tempfile.mkdtemp(prefix="qa1226_test_backups_")
    os.environ["BACKUP_DIR"] = tmp_backup
    os.environ["BACKUP_OFFSITE_DIR"] = ""
    get_settings.cache_clear()
    reset_engine(url)
    return url


@pytest.fixture()
def db_session(test_db_url: str):
    from app.db import get_session_factory

    engine = reset_engine(test_db_url)
    # Truncate all application tables between tests for fast clean isolation
    with engine.begin() as conn:
        tables = [tbl.name for tbl in reversed(Base.metadata.sorted_tables)]
        conn.execute(text("TRUNCATE TABLE " + ", ".join(f'public."{t}"' for t in tables) + " CASCADE"))

    factory = get_session_factory()
    db = factory()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def recording_mailer() -> RecordingMailer:
    mailer = RecordingMailer()
    set_mailer_override(mailer)
    try:
        yield mailer
    finally:
        set_mailer_override(None)


@pytest.fixture(autouse=True)
def reset_overrides():
    yield
    set_gemini_provider_override(None)
    set_mailer_override(None)
