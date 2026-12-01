from __future__ import annotations

import ast
import logging
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine

from app.config import PROJECT_ROOT, Settings, get_settings
from app.logging_config import log_event
from app.services.backup import BackupError, create_and_verify_backup

logger = logging.getLogger("qa1226.migrations")

DESTRUCTIVE_OPS = {"drop_table", "drop_column"}


class MigrationSafetyError(RuntimeError):
    pass


def _scan_migration_for_destructive_ops(file_path: Path) -> tuple[bool, list[str]]:
    """Inspect upgrade() body for destructive Alembic ops and check IS_DESTRUCTIVE marker."""
    source = file_path.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(file_path))
    explicitly_marked = False
    found_destructive: list[str] = []

    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "IS_DESTRUCTIVE":
                    if isinstance(node.value, ast.Constant) and node.value.value is True:
                        explicitly_marked = True
        if isinstance(node, ast.FunctionDef) and node.name == "upgrade":
            for child in ast.walk(node):
                if isinstance(child, ast.Call) and isinstance(child.func, ast.Attribute):
                    attr = child.func.attr
                    if attr in DESTRUCTIVE_OPS:
                        found_destructive.append(f"op.{attr}")
                    elif attr == "alter_column":
                        for kw in child.keywords:
                            if kw.arg == "type_":
                                found_destructive.append("op.alter_column(type_=...)")
                    elif attr == "execute" and child.args:
                        arg0 = child.args[0]
                        if isinstance(arg0, ast.Constant) and isinstance(arg0.value, str):
                            upper_sql = arg0.value.upper()
                            if "DROP TABLE" in upper_sql or "DROP COLUMN" in upper_sql or "TRUNCATE " in upper_sql:
                                found_destructive.append("raw DROP/TRUNCATE SQL")
    return explicitly_marked, found_destructive


def get_alembic_config(database_url: str) -> Config:
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "alembic"))
    cfg.set_main_option("sqlalchemy.url", database_url)
    return cfg


def get_pending_revisions(database_url: str) -> list[tuple[str, Path]]:
    cfg = get_alembic_config(database_url)
    script = ScriptDirectory.from_config(cfg)
    engine = create_engine(database_url, pool_pre_ping=True, future=True)
    try:
        with engine.connect() as conn:
            mc = MigrationContext.configure(conn)
            current = mc.get_current_revision()
    finally:
        engine.dispose()

    revs = list(script.iterate_revisions("head", current))
    revs.reverse()
    return [(rev.revision, Path(rev.path)) for rev in revs]


def run_safe_migrations(
    *,
    settings: Settings | None = None,
    database_url: str | None = None,
    allow_destructive: bool = False,
) -> dict[str, object]:
    cfg = settings or get_settings()
    db_url = database_url or cfg.database_url

    pending = get_pending_revisions(db_url)
    if not pending:
        log_event(logger, logging.INFO, "Database schema is already up to date")
        return {"applied": 0, "backup_filename": None}

    # Check destructive operations BEFORE backup/migration
    for rev_id, path in pending:
        marked, ops = _scan_migration_for_destructive_ops(path)
        if ops:
            if not marked:
                raise MigrationSafetyError(
                    f"Migration {rev_id} ({path.name}) contains destructive operations {ops} "
                    "without IS_DESTRUCTIVE = True. Refusing to run."
                )
            if not allow_destructive:
                raise MigrationSafetyError(
                    f"Migration {rev_id} ({path.name}) is marked IS_DESTRUCTIVE = True ({ops}), "
                    "but --allow-destructive flag was not passed. Refusing to run."
                )

    # Mandatory verified backup BEFORE any migration runs
    try:
        backup_res = create_and_verify_backup(
            tier="pre_migration",
            settings=cfg,
            database_url=db_url,
            prune=False,
        )
    except Exception as exc:
        raise MigrationSafetyError(
            f"Pre-migration backup failed; aborting migrations cleanly: {exc}"
        ) from exc

    alembic_cfg = get_alembic_config(db_url)
    # Mark inside config attributes that pre-migration backup succeeded
    alembic_cfg.attributes["pre_migration_backup_verified"] = True
    alembic_cfg.attributes["allow_destructive"] = allow_destructive
    command.upgrade(alembic_cfg, "head")

    log_event(
        logger,
        logging.INFO,
        "Migrations applied safely after verified backup",
        applied=len(pending),
        backup_filename=backup_res.filename,
    )
    return {"applied": len(pending), "backup_filename": backup_res.filename}
