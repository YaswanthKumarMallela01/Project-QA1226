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
from app.services.inbox import ingest_drive_inbox, pack_inbox_packet  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Pack or ingest Scrypt + AES-256-GCM encrypted notes via `$BACKUP_OFFSITE_DIR/inbox/`."
    )
    sub = parser.add_subparsers(dest="cmd")

    p_ingest = sub.add_parser("ingest", help="Scan offsite inbox directory and import encrypted notes into PostgreSQL.")
    p_ingest.add_argument("--inbox-dir", type=Path, default=None, help="Override inbox directory path.")
    p_ingest.add_argument("--enrich", action="store_true", help="Run Gemma 4 enrichment synchronously right after import.")

    p_pack = sub.add_parser("pack", help="Create an encrypted `.qa1226.enc` inbox packet.")
    p_pack.add_argument("--email", required=True, help="Verified target account email.")
    p_pack.add_argument("--text", required=True, help="Raw note text.")
    p_pack.add_argument("--created-at", default=None, help="Original capture ISO timestamp (optional).")
    p_pack.add_argument("--title", default=None, help="Optional manual title.")
    p_pack.add_argument("--author", default=None, help="Optional manual author/speaker.")
    p_pack.add_argument("--source", default=None, help="Optional manual source title.")
    p_pack.add_argument("--out", type=Path, required=True, help="Output encrypted `.qa1226.enc` file path.")

    # Support invoking with default `ingest` when no subcommand is specified
    if not argv and len(sys.argv) == 1:
        args = parser.parse_args(["ingest"])
    else:
        raw_argv = argv if argv is not None else sys.argv[1:]
        if raw_argv and raw_argv[0] not in ("ingest", "pack", "-h", "--help"):
            raw_argv = ["ingest", *raw_argv]
        args = parser.parse_args(raw_argv)

    cfg = get_settings()
    if args.cmd == "pack":
        manual = {}
        if args.title:
            manual["title"] = args.title
        if args.author:
            manual["author_or_speaker"] = args.author
        if args.source:
            manual["source_title"] = args.source
        blob = pack_inbox_packet(
            user_email=args.email,
            raw_text=args.text,
            created_at=args.created_at,
            manual_details=manual or None,
            settings=cfg,
        )
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_bytes(blob)
        print(f"Packed encrypted inbox note ({len(blob)} bytes) -> {args.out}")
        return 0

    report = ingest_drive_inbox(
        settings=cfg,
        inbox_dir=getattr(args, "inbox_dir", None),
        enrich_immediately=getattr(args, "enrich", False),
    )
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
