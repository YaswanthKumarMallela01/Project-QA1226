from __future__ import annotations

import json
import logging
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_session_factory
from app.logging_config import log_event
from app.models import Note, User
from app.services.backup import decrypt_bytes, encrypt_bytes
from app.services.enrichment import enrich_note
from app.services.gemini_client import GeminiProvider
from app.services.notes import create_note_raw
from app.services.security import sha256_text

logger = logging.getLogger("qa1226.inbox")

INBOX_SCHEMA = "qa1226.inbox.v1"


class InboxError(RuntimeError):
    pass


def pack_inbox_packet(
    *,
    user_email: str,
    raw_text: str,
    created_at: datetime | str | None = None,
    manual_details: dict[str, Any] | None = None,
    client_id: str | None = None,
    passphrase: str | None = None,
    settings: Settings | None = None,
) -> bytes:
    """
    Create an encrypted, tamper-authenticated inbox drop packet (`qa1226.inbox.v1`)
    using Scrypt + AES-256-GCM so mobile/Drive drop files never store plaintext notes.
    """
    cfg = settings or get_settings()
    secret = (passphrase if passphrase is not None else cfg.backup_passphrase).strip()
    if not secret:
        raise InboxError("BACKUP_PASSPHRASE must be set to encrypt inbox drop packets.")
    if not raw_text or not raw_text.strip():
        raise InboxError("raw_text cannot be empty.")

    if isinstance(created_at, datetime):
        ts_iso = created_at.astimezone(timezone.utc).isoformat() if created_at.tzinfo else created_at.replace(tzinfo=timezone.utc).isoformat()
    elif isinstance(created_at, str) and created_at.strip():
        parsed = datetime.fromisoformat(created_at.strip().replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        ts_iso = parsed.astimezone(timezone.utc).isoformat()
    else:
        ts_iso = datetime.now(timezone.utc).isoformat()

    packet = {
        "schema": INBOX_SCHEMA,
        "user_email": user_email.strip().lower(),
        "raw_text": raw_text,
        "created_at": ts_iso,
        "manual_details": manual_details or {},
        "client_id": client_id,
    }
    raw_json = json.dumps(packet, ensure_ascii=False).encode("utf-8")
    return encrypt_bytes(raw_json, secret)


def _archive_file(src: Path, dest_dir: Path, error_detail: str | None = None) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / src.name
    if target.exists():
        stem = src.stem
        suffix = src.suffix
        ts_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        target = dest_dir / f"{stem}_{ts_tag}{suffix}"
    shutil.move(str(src), str(target))
    if error_detail:
        err_file = target.with_name(target.name + ".error.txt")
        err_file.write_text(error_detail, encoding="utf-8")
    return target


def ingest_drive_inbox(
    db: Session | None = None,
    *,
    settings: Settings | None = None,
    inbox_dir: Path | None = None,
    enrich_immediately: bool = False,
    provider: GeminiProvider | None = None,
) -> dict[str, Any]:
    """
    Scan `$BACKUP_OFFSITE_DIR/inbox/` (or `inbox_dir`) for encrypted `.enc` packets,
    decrypt & verify AEAD tag, deduplicate against active user notes by `raw_checksum`,
    preserve original `created_at` timestamps, archive processed files, and enqueue enrichment.
    """
    cfg = settings or get_settings()
    root = inbox_dir or (cfg.offsite_path / "inbox" if cfg.offsite_path else None)
    if root is None or not root.exists():
        return {"scanned": 0, "imported": 0, "duplicates": 0, "rejected": 0, "enriched": 0, "inbox_dir": str(root) if root else None}

    passphrase = (cfg.backup_passphrase or "").strip()
    if not passphrase:
        log_event(logger, logging.WARNING, "Drive inbox scan skipped because BACKUP_PASSPHRASE is empty")
        return {"scanned": 0, "imported": 0, "duplicates": 0, "rejected": 0, "enriched": 0, "inbox_dir": str(root)}

    processed_dir = root / ".processed"
    rejected_dir = root / ".rejected"

    files = sorted(
        [
            p
            for p in root.iterdir()
            if p.is_file() and (p.name.endswith(".enc") or p.name.endswith(".qa1226"))
        ],
        key=lambda p: p.name,
    )
    if not files:
        return {"scanned": 0, "imported": 0, "duplicates": 0, "rejected": 0, "enriched": 0, "inbox_dir": str(root)}

    own_session = db is None
    session = db if db is not None else get_session_factory()()

    imported = 0
    duplicates = 0
    rejected = 0
    enriched = 0
    created_note_ids: list[str] = []

    try:
        for file_path in files:
            try:
                blob = file_path.read_bytes()
                plaintext = decrypt_bytes(blob, passphrase)
                payload = json.loads(plaintext.decode("utf-8"))
                if not isinstance(payload, dict) or payload.get("schema") != INBOX_SCHEMA:
                    raise InboxError("Invalid inbox packet schema")

                raw_text = str(payload.get("raw_text") or "")
                if not raw_text.strip():
                    raise InboxError("Empty raw_text in inbox packet")

                user_email = str(payload.get("user_email") or "").strip().lower()
                if not user_email:
                    raise InboxError("Missing user_email in inbox packet")

                user = session.execute(
                    select(User).where(User.email == user_email, User.is_verified.is_(True))
                ).scalar_one_or_none()
                if user is None:
                    raise InboxError(f"Unknown or unverified target account: {user_email}")

                created_raw = payload.get("created_at")
                created_dt: datetime | None = None
                if isinstance(created_raw, str) and created_raw.strip():
                    parsed_dt = datetime.fromisoformat(created_raw.strip().replace("Z", "+00:00"))
                    if parsed_dt.tzinfo is None:
                        parsed_dt = parsed_dt.replace(tzinfo=timezone.utc)
                    created_dt = parsed_dt.astimezone(timezone.utc)

                checksum = sha256_text(raw_text)
                existing = session.execute(
                    select(Note.id).where(
                        Note.user_id == user.id,
                        Note.raw_checksum == checksum,
                        Note.deleted_at.is_(None),
                    )
                ).scalar_one_or_none()

                if existing is not None:
                    duplicates += 1
                    _archive_file(file_path, processed_dir)
                    log_event(logger, logging.INFO, "Skipped duplicate Drive inbox packet", filename=file_path.name, note_id=str(existing))
                    continue

                manual = payload.get("manual_details")
                manual_dict = manual if isinstance(manual, dict) else None
                note = create_note_raw(
                    session,
                    user,
                    raw_text,
                    manual_details=manual_dict,
                    settings=cfg,
                    created_at=created_dt,
                )
                imported += 1
                created_note_ids.append(str(note.id))
                _archive_file(file_path, processed_dir)
                log_event(logger, logging.INFO, "Ingested encrypted Drive inbox packet", filename=file_path.name, note_id=str(note.id))

                if enrich_immediately:
                    res_note = enrich_note(session, note.id, provider=provider, settings=cfg)
                    if res_note and res_note.enrichment_status == "completed":
                        enriched += 1
            except Exception as exc:
                session.rollback()
                rejected += 1
                _archive_file(file_path, rejected_dir, error_detail=str(exc))
                log_event(logger, logging.WARNING, "Rejected Drive inbox packet", filename=file_path.name, error=str(exc))
    finally:
        if own_session:
            session.close()

    return {
        "scanned": len(files),
        "imported": imported,
        "duplicates": duplicates,
        "rejected": rejected,
        "enriched": enriched,
        "note_ids": created_note_ids,
        "inbox_dir": str(root),
    }
