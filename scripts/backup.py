from __future__ import annotations

import argparse
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.logging_config import configure_logging  # noqa: E402
from app.services.backup import check_offsite_configured_warning, create_and_verify_backup  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Create and immediately verify an encrypted database backup.")
    parser.add_argument("--tier", default="manual", choices=["manual", "daily", "weekly", "monthly"])
    parser.add_argument("--no-prune", action="store_true")
    args = parser.parse_args()
    configure_logging()

    check_offsite_configured_warning()
    res = create_and_verify_backup(tier=args.tier, prune=not args.no_prune)
    print(f"Backup OK: {res.local_path}")
    print(f"Manifest : {res.manifest_path}")
    print(f"Encrypted: {res.encrypted} | Size: {res.size_bytes} bytes | SHA-256: {res.sha256}")
    if res.offsite_path:
        print(f"Offsite  : {res.offsite_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
