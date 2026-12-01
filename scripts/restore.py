from __future__ import annotations

import argparse
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.logging_config import configure_logging  # noqa: E402
from app.services.backup import restore_backup  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Restore an encrypted backup into a fresh scratch DB (default) or replace the live DB."
    )
    parser.add_argument("backup_file", help="Path to backup file (.dump.gz.enc or .dump.gz)")
    parser.add_argument("--to-new-db", action="store_true", default=True, help="Restore to a fresh scratch DB (default)")
    parser.add_argument("--target-db", help="Explicit scratch database name when restoring to a new DB")
    parser.add_argument("--replace-live", action="store_true", help="Replace the live database (DANGEROUS)")
    parser.add_argument(
        "--confirm-replace-live",
        action="store_true",
        help="Explicit confirmation required to replace the live database",
    )
    args = parser.parse_args()

    configure_logging()
    report = restore_backup(
        Path(args.backup_file),
        target_db_name=args.target_db,
        replace_live=args.replace_live,
        confirm_replace_live=args.confirm_replace_live,
    )

    print(f"\n=== RESTORE REPORT ({report.target_database}) ===")
    print(f"{'Table':<24} {'Manifest':>10} {'Restored':>10}")
    print("-" * 46)
    all_tables = sorted(set(report.manifest_table_counts) | set(report.restored_table_counts))
    for tbl in all_tables:
        exp = report.manifest_table_counts.get(tbl, "-")
        act = report.restored_table_counts.get(tbl, "-")
        print(f"{tbl:<24} {str(exp):>10} {str(act):>10}")
    print("-" * 46)
    print(f"Notes digest match    : {report.manifest_notes_digest == report.restored_notes_digest}")
    print(f"Revisions digest match: {report.manifest_revisions_digest == report.restored_revisions_digest}")

    if not report.matched:
        print("\nMISMATCHES DETECTED:", file=sys.stderr)
        for m in report.mismatches:
            print(f"  - {m}", file=sys.stderr)
        return 1

    print("\nRESTORE VERIFIED: 100% row-count and checksum parity.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
