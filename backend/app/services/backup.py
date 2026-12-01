from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import secrets
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from sqlalchemy import create_engine, text

from app.config import Settings, get_settings
from app.logging_config import log_event
from app.services.mailer import send_admin_alert

logger = logging.getLogger("qa1226.backup")

BACKUP_MAGIC = b"QA1226B1"
SCRYPT_N = 2**16
SCRYPT_R = 8
SCRYPT_P = 1
KEY_LEN = 32
SALT_LEN = 16
NONCE_LEN = 12


class BackupError(RuntimeError):
    pass


class BackupConfigurationError(BackupError):
    pass


class BackupVerificationError(BackupError):
    pass


@dataclass
class BackupResult:
    filename: str
    local_path: Path
    manifest_path: Path
    offsite_path: Path | None
    encrypted: bool
    sha256: str
    size_bytes: int
    verified: bool
    manifest: dict[str, Any]
    created_at: datetime


@dataclass
class RestoreReport:
    target_database: str
    manifest_table_counts: dict[str, int]
    restored_table_counts: dict[str, int]
    manifest_notes_digest: str
    restored_notes_digest: str
    manifest_revisions_digest: str
    restored_revisions_digest: str
    matched: bool
    mismatches: list[str]


def _derive_key(passphrase: str, salt: bytes) -> bytes:
    kdf = Scrypt(salt=salt, length=KEY_LEN, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P)
    return kdf.derive(passphrase.encode("utf-8"))


def encrypt_bytes(plaintext: bytes, passphrase: str) -> bytes:
    compressed = gzip.compress(plaintext, compresslevel=6)
    salt = os.urandom(SALT_LEN)
    nonce = os.urandom(NONCE_LEN)
    key = _derive_key(passphrase, salt)
    ciphertext = AESGCM(key).encrypt(nonce, compressed, BACKUP_MAGIC)
    return BACKUP_MAGIC + salt + nonce + ciphertext


def decrypt_bytes(blob: bytes, passphrase: str) -> bytes:
    if not blob.startswith(BACKUP_MAGIC):
        raise BackupVerificationError("Invalid backup header magic bytes.")
    offset = len(BACKUP_MAGIC)
    salt = blob[offset : offset + SALT_LEN]
    offset += SALT_LEN
    nonce = blob[offset : offset + NONCE_LEN]
    offset += NONCE_LEN
    ciphertext = blob[offset:]
    key = _derive_key(passphrase, salt)
    try:
        compressed = AESGCM(key).decrypt(nonce, ciphertext, BACKUP_MAGIC)
        return gzip.decompress(compressed)
    except Exception as exc:
        raise BackupVerificationError(f"Decryption or decompression failed: {exc}") from exc


def _sqlalchemy_to_libpq_url(database_url: str) -> str:
    return database_url.replace("postgresql+psycopg://", "postgresql://").replace(
        "postgresql+psycopg2://", "postgresql://"
    )


def _parsed_db_info(database_url: str) -> dict[str, str]:
    libpq = _sqlalchemy_to_libpq_url(database_url)
    parsed = urlparse(libpq)
    return {
        "scheme": parsed.scheme,
        "username": parsed.username or "postgres",
        "password": parsed.password or "",
        "hostname": parsed.hostname or "localhost",
        "port": str(parsed.port or 5432),
        "dbname": (parsed.path or "/postgres").lstrip("/"),
    }


def _replace_db_in_url(database_url: str, new_dbname: str) -> str:
    parsed = urlparse(database_url)
    return urlunparse(parsed._replace(path=f"/{new_dbname}"))


def _has_local_pg_tool(tool: str) -> str | None:
    return shutil.which(tool)


def _run_pg_command(
    tool: str,
    args: list[str],
    db_url: str,
    settings: Settings,
    input_bytes: bytes | None = None,
) -> bytes:
    info = _parsed_db_info(db_url)
    local_bin = _has_local_pg_tool(tool)
    if local_bin:
        env = os.environ.copy()
        env["PGPASSWORD"] = info["password"]
        cmd = [
            local_bin,
            "-h",
            info["hostname"],
            "-p",
            info["port"],
            "-U",
            info["username"],
            *args,
        ]
        proc = subprocess.run(cmd, input=input_bytes, capture_output=True, env=env, check=False)
        if proc.returncode != 0:
            raise BackupError(
                f"{tool} failed (code {proc.returncode}): {proc.stderr.decode('utf-8', errors='replace')}"
            )
        return proc.stdout

    # Host fallback: invoke inside docker db container if host lacks pg_dump/pg_restore
    docker_bin = shutil.which("docker")
    if not docker_bin:
        raise BackupError(f"{tool} is not installed locally and docker CLI is unavailable.")

    # When executing inside the db container, connect via localhost inside container
    container_args = [docker_bin, "exec"]
    if input_bytes is not None:
        container_args.append("-i")
    container_args.extend(
        [
            "-e",
            f"PGPASSWORD={info['password']}",
            settings.docker_db_container,
            tool,
            "-h",
            "127.0.0.1",
            "-p",
            "5432",
            "-U",
            info["username"],
            *args,
        ]
    )
    proc = subprocess.run(
        container_args,
        input=input_bytes,
        stdin=None if input_bytes is not None else subprocess.DEVNULL,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise BackupError(
            f"docker exec {tool} failed (code {proc.returncode}): {proc.stderr.decode('utf-8', errors='replace')}"
        )
    return proc.stdout


def _collect_db_manifest_data(database_url: str) -> dict[str, Any]:
    engine = create_engine(database_url, pool_pre_ping=True, future=True)
    try:
        with engine.connect() as conn:
            tables = [
                row[0]
                for row in conn.execute(
                    text(
                        "SELECT tablename FROM pg_tables "
                        "WHERE schemaname = 'public' ORDER BY tablename"
                    )
                ).fetchall()
            ]
            table_counts: dict[str, int] = {}
            for tbl in tables:
                # Safe identifier quoting using double-quotes after pg_tables catalog lookup
                safe_tbl = tbl.replace('"', '""')
                cnt = conn.execute(text(f'SELECT COUNT(*) FROM public."{safe_tbl}"')).scalar_one()
                table_counts[tbl] = int(cnt)

            alembic_rev = None
            if "alembic_version" in table_counts:
                alembic_rev = conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar_one_or_none()

            notes_digest = hashlib.sha256(b"").hexdigest()
            if "notes" in table_counts:
                rows = conn.execute(
                    text(
                        "SELECT id::text, raw_checksum, version, COALESCE(deleted_at::text, '') "
                        "FROM public.notes ORDER BY id"
                    )
                ).fetchall()
                h = hashlib.sha256()
                for r in rows:
                    h.update(f"{r[0]}|{r[1]}|{r[2]}|{r[3]}\n".encode("utf-8"))
                notes_digest = h.hexdigest()

            revisions_digest = hashlib.sha256(b"").hexdigest()
            if "note_revisions" in table_counts:
                rows = conn.execute(
                    text(
                        "SELECT id::text, note_id::text, version, raw_checksum "
                        "FROM public.note_revisions ORDER BY id"
                    )
                ).fetchall()
                h = hashlib.sha256()
                for r in rows:
                    h.update(f"{r[0]}|{r[1]}|{r[2]}|{r[3]}\n".encode("utf-8"))
                revisions_digest = h.hexdigest()

            db_size_bytes = conn.execute(text("SELECT pg_database_size(current_database())")).scalar_one()
    finally:
        engine.dispose()

    return {
        "alembic_revision": alembic_rev,
        "table_counts": table_counts,
        "notes_checksum_digest": notes_digest,
        "revisions_checksum_digest": revisions_digest,
        "db_size_bytes": int(db_size_bytes),
    }


def _atomic_write_bytes(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.{secrets.token_hex(4)}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, dest)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def _manifest_for_backup(backup_path: Path) -> Path:
    return Path(f"{backup_path}.manifest.json")


def verify_backup(backup_path: Path, settings: Settings | None = None) -> dict[str, Any]:
    cfg = settings or get_settings()
    if not backup_path.exists():
        raise BackupVerificationError(f"Backup file missing: {backup_path}")
    manifest_path = _manifest_for_backup(backup_path)
    if not manifest_path.exists():
        raise BackupVerificationError(f"Manifest file missing: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    raw_blob = backup_path.read_bytes()
    actual_sha = hashlib.sha256(raw_blob).hexdigest()
    if actual_sha != manifest.get("sha256"):
        raise BackupVerificationError(
            f"SHA-256 mismatch for {backup_path.name}: expected {manifest.get('sha256')}, got {actual_sha}"
        )

    encrypted = bool(manifest.get("encrypted", True))
    if encrypted:
        if not cfg.backup_passphrase:
            raise BackupConfigurationError("BACKUP_PASSPHRASE is required to verify encrypted backups.")
        dump_bytes = decrypt_bytes(raw_blob, cfg.backup_passphrase)
    else:
        try:
            dump_bytes = gzip.decompress(raw_blob)
        except Exception as exc:
            raise BackupVerificationError(f"Gzip decompression failed: {exc}") from exc

    # Verify custom archive structure using pg_restore --list
    local_pg_restore = _has_local_pg_tool("pg_restore")
    if local_pg_restore:
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=".dump", delete=False) as tf:
                tf.write(dump_bytes)
                tmp_path = Path(tf.name)
            proc = subprocess.run([local_pg_restore, "--list", str(tmp_path)], capture_output=True, check=False)
            if proc.returncode != 0:
                raise BackupVerificationError(
                    f"pg_restore --list failed: {proc.stderr.decode('utf-8', errors='replace')}"
                )
            toc = proc.stdout.decode("utf-8", errors="replace")
        finally:
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
    else:
        docker_bin = shutil.which("docker")
        if not docker_bin:
            raise BackupVerificationError("Neither pg_restore nor docker CLI available to verify backup.")
        proc = subprocess.run(
            [docker_bin, "exec", "-i", cfg.docker_db_container, "pg_restore", "--list"],
            input=dump_bytes,
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise BackupVerificationError(
                f"docker exec pg_restore --list failed: {proc.stderr.decode('utf-8', errors='replace')}"
            )
        toc = proc.stdout.decode("utf-8", errors="replace")

    for tbl in manifest.get("table_counts", {}):
        # pg_restore --list prints lines like "... TABLE DATA public notes ..."
        if f"TABLE DATA public {tbl}" not in toc and f"TABLE public {tbl}" not in toc:
            raise BackupVerificationError(f"Expected table '{tbl}' missing from backup archive TOC.")

    return manifest


def _create_single_backup_attempt(
    tier: str,
    settings: Settings,
    database_url: str,
) -> BackupResult:
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y%m%d_%H%M%S")
    suffix = secrets.token_hex(3)

    passphrase = settings.backup_passphrase.strip()
    encrypted = bool(passphrase)
    if not encrypted:
        if not settings.backup_unencrypted_ok:
            raise BackupConfigurationError(
                "BACKUP_PASSPHRASE is empty and BACKUP_UNENCRYPTED_OK is not true. "
                "Refusing to create unencrypted backup."
            )
        log_event(
            logger,
            logging.WARNING,
            "UNENCRYPTED BACKUP MODE ENABLED via BACKUP_UNENCRYPTED_OK=true! Backup is NOT encrypted.",
        )

    db_info = _parsed_db_info(database_url)
    manifest_stats = _collect_db_manifest_data(database_url)
    dump_bytes = _run_pg_command(
        "pg_dump",
        ["--format=custom", "--no-owner", "--no-privileges", "-d", db_info["dbname"]],
        database_url,
        settings,
    )

    if encrypted:
        payload = encrypt_bytes(dump_bytes, passphrase)
        filename = f"qa1226_{tier}_{stamp}_{suffix}.dump.gz.enc"
    else:
        payload = gzip.compress(dump_bytes, compresslevel=6)
        filename = f"qa1226_{tier}_{stamp}_{suffix}.dump.gz"

    sha256 = hashlib.sha256(payload).hexdigest()
    size_bytes = len(payload)
    manifest: dict[str, Any] = {
        "version": 1,
        "tier": tier,
        "created_at_utc": now.isoformat(),
        "database": db_info["dbname"],
        "encrypted": encrypted,
        "sha256": sha256,
        "size_bytes": size_bytes,
        "verified": False,
        **manifest_stats,
    }

    backup_dir = settings.backup_path
    local_path = backup_dir / filename
    manifest_path = _manifest_for_backup(local_path)

    _atomic_write_bytes(local_path, payload)
    _atomic_write_bytes(manifest_path, json.dumps(manifest, indent=2).encode("utf-8"))

    # Immediately verify
    verify_backup(local_path, settings)
    manifest["verified"] = True
    manifest["verified_at_utc"] = datetime.now(timezone.utc).isoformat()
    _atomic_write_bytes(manifest_path, json.dumps(manifest, indent=2).encode("utf-8"))

    offsite_copied: Path | None = None
    offsite_dir = settings.offsite_path
    if offsite_dir is not None:
        offsite_copied = offsite_dir / filename
        _atomic_write_bytes(offsite_copied, payload)
        _atomic_write_bytes(_manifest_for_backup(offsite_copied), json.dumps(manifest, indent=2).encode("utf-8"))

    _record_backup_in_db(
        database_url=database_url,
        filename=filename,
        local_path=str(local_path),
        offsite_path=str(offsite_copied) if offsite_copied else None,
        encrypted=encrypted,
        sha256=sha256,
        size_bytes=size_bytes,
        manifest=manifest,
        verified=True,
        verified_at=datetime.now(timezone.utc),
        tier=tier,
        created_at=now,
    )

    return BackupResult(
        filename=filename,
        local_path=local_path,
        manifest_path=manifest_path,
        offsite_path=offsite_copied,
        encrypted=encrypted,
        sha256=sha256,
        size_bytes=size_bytes,
        verified=True,
        manifest=manifest,
        created_at=now,
    )


def _record_backup_in_db(
    *,
    database_url: str,
    filename: str,
    local_path: str,
    offsite_path: str | None,
    encrypted: bool,
    sha256: str,
    size_bytes: int,
    manifest: dict[str, Any],
    verified: bool,
    verified_at: datetime | None,
    tier: str,
    created_at: datetime,
) -> None:
    engine = create_engine(database_url, pool_pre_ping=True, future=True)
    try:
        with engine.begin() as conn:
            exists = conn.execute(
                text(
                    "SELECT 1 FROM information_schema.tables "
                    "WHERE table_schema = 'public' AND table_name = 'backup_records'"
                )
            ).scalar_one_or_none()
            if not exists:
                return
            import uuid

            conn.execute(
                text(
                    "INSERT INTO public.backup_records "
                    "(id, filename, local_path, offsite_path, encrypted, sha256, size_bytes, manifest, verified, verified_at, tier, created_at) "
                    "VALUES (:id, :filename, :local_path, :offsite_path, :encrypted, :sha256, :size_bytes, CAST(:manifest AS jsonb), :verified, :verified_at, :tier, :created_at)"
                ),
                {
                    "id": str(uuid.uuid4()),
                    "filename": filename,
                    "local_path": local_path,
                    "offsite_path": offsite_path,
                    "encrypted": encrypted,
                    "sha256": sha256,
                    "size_bytes": size_bytes,
                    "manifest": json.dumps(manifest),
                    "verified": verified,
                    "verified_at": verified_at,
                    "tier": tier,
                    "created_at": created_at,
                },
            )
    except Exception as exc:
        log_event(logger, logging.WARNING, "Could not insert backup_records row", error=str(exc))
    finally:
        engine.dispose()


def create_and_verify_backup(
    tier: str = "manual",
    settings: Settings | None = None,
    database_url: str | None = None,
    prune: bool = True,
) -> BackupResult:
    cfg = settings or get_settings()
    db_url = database_url or cfg.database_url
    last_exc: Exception | None = None
    for attempt in range(1, 3):
        try:
            result = _create_single_backup_attempt(tier=tier, settings=cfg, database_url=db_url)
            log_event(
                logger,
                logging.INFO,
                "Backup created and verified",
                filename=result.filename,
                tier=tier,
                encrypted=result.encrypted,
                size_bytes=result.size_bytes,
                offsite_configured=result.offsite_path is not None,
            )
            if prune:
                prune_backups(cfg.backup_path)
                if cfg.offsite_path is not None:
                    prune_backups(cfg.offsite_path)
            return result
        except BackupConfigurationError:
            raise
        except Exception as exc:
            last_exc = exc
            log_event(
                logger,
                logging.ERROR,
                "Backup or verification attempt failed",
                attempt=attempt,
                tier=tier,
                error=str(exc),
            )

    send_admin_alert(
        "Backup verification failed",
        f"Both backup attempts failed for tier={tier}. Error: {last_exc}",
        settings=cfg,
    )
    raise BackupVerificationError(f"Backup failed after retry: {last_exc}")


def list_verified_backups(backup_dir: Path) -> list[tuple[Path, dict[str, Any], datetime]]:
    if not backup_dir.exists():
        return []
    entries: list[tuple[Path, dict[str, Any], datetime]] = []
    for p in sorted(backup_dir.iterdir()):
        if not p.is_file():
            continue
        if not (p.name.endswith(".dump.gz.enc") or p.name.endswith(".dump.gz")):
            continue
        mpath = _manifest_for_backup(p)
        if not mpath.exists():
            continue
        try:
            manifest = json.loads(mpath.read_text(encoding="utf-8"))
            if not manifest.get("verified", False):
                continue
            dt = datetime.fromisoformat(manifest["created_at_utc"])
            entries.append((p, manifest, dt))
        except Exception:
            continue
    entries.sort(key=lambda item: item[2], reverse=True)
    return entries


def newest_verified_backup(settings: Settings | None = None) -> tuple[Path, dict[str, Any], datetime] | None:
    cfg = settings or get_settings()
    entries = list_verified_backups(cfg.backup_path)
    return entries[0] if entries else None


def prune_backups(backup_dir: Path) -> list[Path]:
    """Keep 14 daily, 8 weekly, 12 monthly; NEVER delete newest verified; never prune if newest is unverified."""
    if not backup_dir.exists():
        return []

    # Check newest archive file overall (even unverified) — if newest isn't verified, refuse to prune!
    all_archives = [
        p for p in backup_dir.iterdir()
        if p.is_file() and (p.name.endswith(".dump.gz.enc") or p.name.endswith(".dump.gz"))
    ]
    if not all_archives:
        return []
    all_archives.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    newest_archive = all_archives[0]
    newest_mpath = _manifest_for_backup(newest_archive)
    if not newest_mpath.exists():
        log_event(logger, logging.WARNING, "Refusing to prune: newest backup has no manifest")
        return []
    try:
        newest_manifest = json.loads(newest_mpath.read_text(encoding="utf-8"))
        if not newest_manifest.get("verified", False):
            log_event(logger, logging.WARNING, "Refusing to prune: newest backup is not verified")
            return []
    except Exception:
        return []

    verified = list_verified_backups(backup_dir)
    if not verified:
        return []

    keep_paths: set[Path] = {verified[0][0]}  # Always protect newest verified backup
    daily_buckets: dict[str, Path] = {}
    weekly_buckets: dict[str, Path] = {}
    monthly_buckets: dict[str, Path] = {}

    for path, _manifest, dt in verified:
        day_key = dt.strftime("%Y-%m-%d")
        iso = dt.isocalendar()
        week_key = f"{iso.year}-W{iso.week:02d}"
        month_key = dt.strftime("%Y-%m")
        if day_key not in daily_buckets and len(daily_buckets) < 14:
            daily_buckets[day_key] = path
        if week_key not in weekly_buckets and len(weekly_buckets) < 8:
            weekly_buckets[week_key] = path
        if month_key not in monthly_buckets and len(monthly_buckets) < 12:
            monthly_buckets[month_key] = path

    keep_paths.update(daily_buckets.values())
    keep_paths.update(weekly_buckets.values())
    keep_paths.update(monthly_buckets.values())

    removed: list[Path] = []
    for path, _manifest, _dt in verified:
        if path not in keep_paths:
            mpath = _manifest_for_backup(path)
            path.unlink(missing_ok=True)
            mpath.unlink(missing_ok=True)
            removed.append(path)
    return removed


def restore_backup(
    backup_path: Path,
    *,
    settings: Settings | None = None,
    database_url: str | None = None,
    target_db_name: str | None = None,
    replace_live: bool = False,
    confirm_replace_live: bool = False,
) -> RestoreReport:
    cfg = settings or get_settings()
    live_url = database_url or cfg.database_url
    manifest = verify_backup(backup_path, cfg)

    if replace_live and not confirm_replace_live:
        raise BackupConfigurationError(
            "Replacing the live database requires explicit confirm_replace_live=True (--confirm-replace-live)."
        )

    if replace_live:
        # Take safety backup of current live DB first
        create_and_verify_backup(tier="pre_restore", settings=cfg, database_url=live_url, prune=False)

    # Decrypt/decompress dump to bytes
    raw_blob = backup_path.read_bytes()
    if manifest.get("encrypted", True):
        dump_bytes = decrypt_bytes(raw_blob, cfg.backup_passphrase)
    else:
        dump_bytes = gzip.decompress(raw_blob)

    live_info = _parsed_db_info(live_url)
    admin_url = _replace_db_in_url(live_url, "postgres")

    if replace_live:
        dest_db = live_info["dbname"]
    else:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        dest_db = target_db_name or f"qa1226_restore_{stamp}_{secrets.token_hex(2)}"

    dest_url = _replace_db_in_url(live_url, dest_db)

    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT", future=True)
    try:
        with admin_engine.connect() as conn:
            safe_db = dest_db.replace('"', '""')
            if replace_live:
                conn.execute(
                    text(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                        "WHERE datname = :db AND pid <> pg_backend_pid()"
                    ),
                    {"db": dest_db},
                )
                conn.execute(text(f'DROP DATABASE IF EXISTS "{safe_db}"'))
            exists = conn.execute(
                text("SELECT 1 FROM pg_database WHERE datname = :db"), {"db": dest_db}
            ).scalar_one_or_none()
            if exists:
                raise BackupError(f"Target restore database '{dest_db}' already exists.")
            conn.execute(text(f'CREATE DATABASE "{safe_db}"'))
    finally:
        admin_engine.dispose()

    # Enable extensions before pg_restore
    dest_engine = create_engine(dest_url, isolation_level="AUTOCOMMIT", future=True)
    try:
        with dest_engine.connect() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
    finally:
        dest_engine.dispose()

    # Restore via pg_restore (using stdin when via docker or temp file locally)
    local_pg_restore = _has_local_pg_tool("pg_restore")
    if local_pg_restore:
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=".dump", delete=False) as tf:
                tf.write(dump_bytes)
                tmp_path = Path(tf.name)
            _run_pg_command(
                "pg_restore",
                ["--no-owner", "--no-privileges", "--exit-on-error", "-d", dest_db, str(tmp_path)],
                dest_url,
                cfg,
            )
        finally:
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
    else:
        _run_pg_command(
            "pg_restore",
            ["--no-owner", "--no-privileges", "--exit-on-error", "-d", dest_db],
            dest_url,
            cfg,
            input_bytes=dump_bytes,
        )

    restored_stats = _collect_db_manifest_data(dest_url)
    expected_counts = manifest.get("table_counts", {})
    actual_counts = restored_stats["table_counts"]

    mismatches: list[str] = []
    for tbl, expected_cnt in expected_counts.items():
        actual_cnt = actual_counts.get(tbl)
        if actual_cnt != expected_cnt:
            mismatches.append(f"table {tbl}: expected {expected_cnt}, got {actual_cnt}")
    for tbl in actual_counts:
        if tbl not in expected_counts:
            mismatches.append(f"unexpected extra table {tbl} in restored DB")

    if restored_stats["notes_checksum_digest"] != manifest.get("notes_checksum_digest"):
        mismatches.append("notes_checksum_digest mismatch")
    if restored_stats["revisions_checksum_digest"] != manifest.get("revisions_checksum_digest"):
        mismatches.append("revisions_checksum_digest mismatch")

    return RestoreReport(
        target_database=dest_db,
        manifest_table_counts=expected_counts,
        restored_table_counts=actual_counts,
        manifest_notes_digest=manifest.get("notes_checksum_digest", ""),
        restored_notes_digest=restored_stats["notes_checksum_digest"],
        manifest_revisions_digest=manifest.get("revisions_checksum_digest", ""),
        restored_revisions_digest=restored_stats["revisions_checksum_digest"],
        matched=len(mismatches) == 0,
        mismatches=mismatches,
    )


def maybe_alert_stale_backups(settings: Settings | None = None) -> None:
    cfg = settings or get_settings()
    newest = newest_verified_backup(cfg)
    now = datetime.now(timezone.utc)
    if newest is not None and (now - newest[2]) < timedelta(hours=48):
        return

    alert_state_file = cfg.backup_path / ".last_stale_alert.json"
    if alert_state_file.exists():
        try:
            data = json.loads(alert_state_file.read_text(encoding="utf-8"))
            last_sent = datetime.fromisoformat(data["last_sent_utc"])
            if (now - last_sent) < timedelta(hours=24):
                return
        except Exception:
            pass

    age_str = "never" if newest is None else f"{(now - newest[2]).total_seconds() / 3600:.1f}h ago"
    sent = send_admin_alert(
        "No verified backup in over 48 hours",
        f"Latest verified backup was {age_str}. Please run `make backup` or check logs immediately.",
        settings=cfg,
    )
    if sent:
        _atomic_write_bytes(
            alert_state_file,
            json.dumps({"last_sent_utc": now.isoformat()}).encode("utf-8"),
        )


def check_offsite_configured_warning(settings: Settings | None = None) -> bool:
    cfg = settings or get_settings()
    if cfg.offsite_path is None:
        log_event(
            logger,
            logging.WARNING,
            "BACKUP_OFFSITE_DIR is not configured! Backups are stored ONLY locally. "
            "Point BACKUP_OFFSITE_DIR to a Google Drive / OneDrive / cloud-synced folder.",
        )
        return False
    return True
