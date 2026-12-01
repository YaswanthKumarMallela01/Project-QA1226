from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from app.config import Settings
from app.models import User
from app.services.backup import (
    BackupVerificationError,
    _replace_db_in_url,
    create_and_verify_backup,
    prune_backups,
    restore_backup,
    verify_backup,
)
from app.services.migrations import MigrationSafetyError, _scan_migration_for_destructive_ops, run_safe_migrations
from app.services.notes import create_note_raw, edit_note_text, soft_delete_note
from app.services.security import hash_password


def _make_test_settings(tmp_path: Path, db_url: str, *, offsite: bool = True) -> Settings:
    backup_dir = tmp_path / "backups"
    offsite_dir = tmp_path / "offsite" if offsite else None
    return Settings(
        database_url=db_url,
        app_env="test",
        dev_otp_console=False,
        backup_dir=str(backup_dir),
        backup_offsite_dir=str(offsite_dir) if offsite_dir else "",
        backup_passphrase="drill-secret-passphrase-2026",
        backup_unencrypted_ok=False,
        backup_confirm_passphrase_saved=True,
        admin_email="admin@qa1226.test",
    )


def test_backup_verify_and_restore_drill_parity(db_session, test_db_url: str, tmp_path: Path, recording_mailer):
    cfg = _make_test_settings(tmp_path, test_db_url, offsite=True)

    user = User(
        email="owner@qa1226.test",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Owner",
        timezone="Asia/Kolkata",
    )
    db_session.add(user)
    db_session.commit()

    # Create active note, edit it (creates revision v2), and create a trashed note
    n1 = create_note_raw(db_session, user, "First thought about systems and habits.")
    n1 = edit_note_text(db_session, user, n1.id, raw_text="Edited thought about reliable systems.", expected_version=1)
    n2 = create_note_raw(db_session, user, "Note destined for trash.")
    soft_delete_note(db_session, user, n2.id)

    res = create_and_verify_backup(tier="manual", settings=cfg, database_url=test_db_url, prune=False)
    assert res.verified is True
    assert res.encrypted is True
    assert res.local_path.exists()
    assert res.manifest_path.exists()
    assert res.offsite_path is not None and res.offsite_path.exists()

    # Tampered backup must fail verification loudly
    tampered_path = tmp_path / "backups" / "tampered.dump.gz.enc"
    tampered_manifest = Path(f"{tampered_path}.manifest.json")
    raw = bytearray(res.local_path.read_bytes())
    raw[-10] ^= 0xFF
    tampered_path.write_bytes(bytes(raw))
    m_data = json.loads(res.manifest_path.read_text(encoding="utf-8"))
    m_data["sha256"] = hashlib.sha256(bytes(raw)).hexdigest()
    tampered_manifest.write_text(json.dumps(m_data), encoding="utf-8")
    with pytest.raises(BackupVerificationError):
        verify_backup(tampered_path, cfg)

    # Restore drill into fresh scratch database
    scratch_name = "qa1226_test_restore_drill"
    report = restore_backup(res.local_path, settings=cfg, database_url=test_db_url, target_db_name=scratch_name)
    try:
        assert report.matched is True, f"Mismatches: {report.mismatches}"
        assert report.manifest_table_counts == report.restored_table_counts
        assert report.restored_table_counts["notes"] == 2
        assert report.restored_table_counts["note_revisions"] == 3  # 2 for n1 + 1 for n2
        assert report.manifest_notes_digest == report.restored_notes_digest
        assert report.manifest_revisions_digest == report.restored_revisions_digest
    finally:
        admin_engine = create_engine(_replace_db_in_url(test_db_url, "postgres"), isolation_level="AUTOCOMMIT")
        with admin_engine.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{scratch_name}"'))
        admin_engine.dispose()


def test_prune_refuses_when_newest_backup_unverified(tmp_path: Path):
    bdir = tmp_path / "backups"
    bdir.mkdir(parents=True)
    old_file = bdir / "qa1226_daily_20261101_020000_aaaaaa.dump.gz.enc"
    old_manifest = Path(f"{old_file}.manifest.json")
    old_file.write_bytes(b"old")
    old_manifest.write_text(
        json.dumps({"verified": True, "created_at_utc": (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()}),
        encoding="utf-8",
    )

    bad_newest = bdir / "qa1226_daily_20261201_020000_bbbbbb.dump.gz.enc"
    bad_manifest = Path(f"{bad_newest}.manifest.json")
    bad_newest.write_bytes(b"corrupt")
    bad_manifest.write_text(
        json.dumps({"verified": False, "created_at_utc": datetime.now(timezone.utc).isoformat()}),
        encoding="utf-8",
    )

    removed = prune_backups(bdir)
    assert removed == []
    assert old_file.exists()


def test_migration_refuses_without_verified_backup(monkeypatch, test_db_url: str, tmp_path: Path):
    cfg = _make_test_settings(tmp_path, test_db_url, offsite=False)

    # Simulate pending revision and failing backup
    monkeypatch.setattr(
        "app.services.migrations.get_pending_revisions",
        lambda _url: [("9999_dummy", Path(__file__))],
    )
    monkeypatch.setattr(
        "app.services.migrations.create_and_verify_backup",
        lambda **_kwargs: (_ for _ in ()).throw(BackupVerificationError("Simulated backup disk full")),
    )
    with pytest.raises(MigrationSafetyError, match="Pre-migration backup failed"):
        run_safe_migrations(settings=cfg, database_url=test_db_url)


def test_destructive_migration_scanner(tmp_path: Path):
    unsafe_mig = tmp_path / "0002_bad.py"
    unsafe_mig.write_text(
        "IS_DESTRUCTIVE = False\ndef upgrade():\n    op.drop_column('notes', 'summary')\n",
        encoding="utf-8",
    )
    marked, ops = _scan_migration_for_destructive_ops(unsafe_mig)
    assert marked is False
    assert "op.drop_column" in ops

    marked_mig = tmp_path / "0003_marked.py"
    marked_mig.write_text(
        "IS_DESTRUCTIVE = True\ndef upgrade():\n    op.drop_table('temp_old')\n",
        encoding="utf-8",
    )
    marked2, ops2 = _scan_migration_for_destructive_ops(marked_mig)
    assert marked2 is True
    assert "op.drop_table" in ops2
