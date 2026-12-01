from __future__ import annotations

import argparse
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.logging_config import configure_logging  # noqa: E402
from app.services.migrations import MigrationSafetyError, run_safe_migrations  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Alembic migrations safely with mandatory pre-migration backup.")
    parser.add_argument(
        "--allow-destructive",
        action="store_true",
        help="Required alongside IS_DESTRUCTIVE = True in a migration file to allow destructive schema changes.",
    )
    args = parser.parse_args()
    configure_logging()
    try:
        res = run_safe_migrations(allow_destructive=args.allow_destructive)
        print(f"Migrations complete: applied={res['applied']}, pre_migration_backup={res['backup_filename']}")
        return 0
    except MigrationSafetyError as exc:
        print(f"MIGRATION ABORTED: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
