from __future__ import annotations

import hashlib
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.services.backup import (  # noqa: E402
    _atomic_write_bytes,
    _manifest_for_backup,
    list_verified_backups,
    prune_backups,
)


def main() -> int:
    cfg = get_settings()
    local_dir = cfg.backup_path
    offsite_dir = cfg.offsite_path

    if offsite_dir is None:
        print("BACKUP_OFFSITE_DIR is not configured in .env; nothing to sync.")
        return 1

    verified = list_verified_backups(local_dir)
    if not verified:
        print(f"No verified backups found in {local_dir}.")
        return 1

    offsite_dir.mkdir(parents=True, exist_ok=True)
    copied = 0
    skipped = 0

    for src_path, manifest, _dt in verified:
        src_manifest = _manifest_for_backup(src_path)
        dst_path = offsite_dir / src_path.name
        dst_manifest = _manifest_for_backup(dst_path)

        expected_sha = manifest.get("sha256")
        if dst_path.exists() and dst_manifest.exists():
            actual_sha = hashlib.sha256(dst_path.read_bytes()).hexdigest()
            if actual_sha == expected_sha:
                skipped += 1
                continue

        blob = src_path.read_bytes()
        if hashlib.sha256(blob).hexdigest() != expected_sha:
            raise RuntimeError(f"Source backup SHA-256 mismatch for {src_path.name}; refusing to sync corrupt file.")

        _atomic_write_bytes(dst_path, blob)
        _atomic_write_bytes(dst_manifest, src_manifest.read_bytes())

        written_sha = hashlib.sha256(dst_path.read_bytes()).hexdigest()
        if written_sha != expected_sha:
            raise RuntimeError(f"Offsite SHA-256 verification failed after writing {dst_path}.")
        copied += 1
        print(f"Synced: {src_path.name} -> {dst_path}")

    removed = prune_backups(offsite_dir)
    print(
        f"Offsite sync complete: copied={copied}, already_synced={skipped}, pruned={len(removed)} | dest={offsite_dir}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
