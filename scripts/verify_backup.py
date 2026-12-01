from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.services.backup import newest_verified_backup, verify_backup  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Decrypt and verify a backup archive and its manifest.")
    parser.add_argument("backup_file", nargs="?", help="Path to backup file (defaults to newest verified backup).")
    args = parser.parse_args()

    cfg = get_settings()
    if args.backup_file:
        path = Path(args.backup_file)
    else:
        newest = newest_verified_backup(cfg)
        if newest is None:
            print("No backups found to verify.", file=sys.stderr)
            return 1
        path = newest[0]

    manifest = verify_backup(path, cfg)
    print(f"VERIFIED OK: {path}")
    print(json.dumps(manifest, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
