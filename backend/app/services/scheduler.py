from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta, timezone

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import func, select

from app.config import Settings, get_settings
from app.db import get_session_factory
from app.logging_config import log_event
from app.models import Note, RecallHistory
from app.services.auth import cleanup_expired_auth_records
from app.services.backup import (
    check_offsite_configured_warning,
    create_and_verify_backup,
    maybe_alert_stale_backups,
    newest_verified_backup,
)
from app.services.digest import run_digest_tick
from app.services.enrichment import retry_pending_enrichments
from app.services.inbox import ingest_drive_inbox
from app.services.notes import purge_expired_trash

logger = logging.getLogger("qa1226.scheduler")

_scheduler: AsyncIOScheduler | None = None
_backup_lock = threading.Lock()


def _latest_user_data_timestamp() -> datetime | None:
    factory = get_session_factory()
    db = factory()
    try:
        latest_note_created = db.execute(select(func.max(Note.created_at))).scalar_one_or_none()
        latest_note_updated = db.execute(select(func.max(Note.updated_at))).scalar_one_or_none()
        latest_note_deleted = db.execute(select(func.max(Note.deleted_at))).scalar_one_or_none()
        latest_recall = db.execute(select(func.max(RecallHistory.created_at))).scalar_one_or_none()
        candidates = [
            dt for dt in (latest_note_created, latest_note_updated, latest_note_deleted, latest_recall) if dt is not None
        ]
        return max(candidates) if candidates else None
    except Exception:
        return None
    finally:
        db.close()


def backup_if_dirty_or_stale(
    *,
    tier: str = "daily",
    max_age: timedelta = timedelta(hours=24),
    min_debounce: timedelta = timedelta(minutes=2),
    settings: Settings | None = None,
) -> bool:
    cfg = settings or get_settings()
    if cfg.app_env == "test":
        return False
    with _backup_lock:
        now = datetime.now(timezone.utc)
        newest = newest_verified_backup(cfg)
        if newest is None:
            create_and_verify_backup(tier=tier, settings=cfg)
            return True
        last_dt = newest[2]
        if (now - last_dt) > max_age:
            create_and_verify_backup(tier=tier, settings=cfg)
            return True
        latest_change = _latest_user_data_timestamp()
        if latest_change is not None and latest_change > last_dt and (now - last_dt) >= min_debounce:
            create_and_verify_backup(tier=tier, settings=cfg)
            return True
        return False


def _job_nightly_backup() -> None:
    try:
        with _backup_lock:
            create_and_verify_backup(tier="daily")
    except Exception as exc:
        log_event(logger, logging.ERROR, "Nightly backup job failed", error=str(exc))


def _job_backup_if_dirty() -> None:
    try:
        backed = backup_if_dirty_or_stale(
            tier="daily",
            max_age=timedelta(hours=24),
            min_debounce=timedelta(minutes=2),
        )
        if backed:
            log_event(logger, logging.INFO, "Auto-backup completed after new user data")
    except Exception as exc:
        log_event(logger, logging.ERROR, "Dirty auto-backup job failed", error=str(exc))


def _job_retry_enrichments() -> None:
    try:
        inbox_res = ingest_drive_inbox(enrich_immediately=False)
        if inbox_res.get("imported"):
            log_event(logger, logging.INFO, "Imported Drive inbox notes", **inbox_res)
    except Exception as exc:
        log_event(logger, logging.ERROR, "Drive inbox scan failed", error=str(exc))

    try:
        count = retry_pending_enrichments(limit=10)
        if count:
            log_event(logger, logging.INFO, "Retried pending note enrichments", processed=count)
    except Exception as exc:
        log_event(logger, logging.ERROR, "Enrichment retry job failed", error=str(exc))


def _job_digest_tick() -> None:
    factory = get_session_factory()
    db = factory()
    try:
        res = run_digest_tick(db)
        if res["sent"] or res["failed"]:
            log_event(logger, logging.INFO, "Daily digest tick finished", **res)
    except Exception as exc:
        log_event(logger, logging.ERROR, "Daily digest tick failed", error=str(exc))
    finally:
        db.close()


def _job_auth_cleanup() -> None:
    factory = get_session_factory()
    db = factory()
    try:
        res = cleanup_expired_auth_records(db)
        db.commit()
        if any(res.values()):
            log_event(logger, logging.INFO, "Expired auth cleanup finished", **res)
    except Exception as exc:
        db.rollback()
        log_event(logger, logging.ERROR, "Expired auth cleanup failed", error=str(exc))
    finally:
        db.close()


def _job_trash_purge() -> None:
    factory = get_session_factory()
    db = factory()
    try:
        res = purge_expired_trash(db)
        if res["skipped_reason"]:
            log_event(logger, logging.WARNING, "Trash purge skipped", reason=res["skipped_reason"])
        elif res["purged"]:
            log_event(logger, logging.INFO, "Expired trash purged", purged=res["purged"])
    except Exception as exc:
        db.rollback()
        log_event(logger, logging.ERROR, "Trash purge job failed", error=str(exc))
    finally:
        db.close()


def _job_backup_alert_check() -> None:
    try:
        maybe_alert_stale_backups()
    except Exception as exc:
        log_event(logger, logging.ERROR, "Backup stale alert check failed", error=str(exc))


def startup_catchup(settings: Settings | None = None) -> None:
    cfg = settings or get_settings()
    if cfg.app_env == "test":
        return

    check_offsite_configured_warning(cfg)

    try:
        backup_if_dirty_or_stale(
            tier="daily",
            max_age=timedelta(hours=24),
            min_debounce=timedelta(seconds=0),
            settings=cfg,
        )
    except Exception as exc:
        log_event(logger, logging.ERROR, "Startup catch-up backup failed", error=str(exc))

    maybe_alert_stale_backups(cfg)
    try:
        inbox_res = ingest_drive_inbox(settings=cfg, enrich_immediately=False)
        if inbox_res.get("imported"):
            log_event(logger, logging.INFO, "Startup ingested Drive inbox notes", **inbox_res)
    except Exception as exc:
        log_event(logger, logging.ERROR, "Startup Drive inbox scan failed", error=str(exc))
    _job_digest_tick()


def shutdown_backup_if_stale(settings: Settings | None = None) -> None:
    cfg = settings or get_settings()
    if cfg.app_env == "test":
        return
    try:
        backup_if_dirty_or_stale(
            tier="shutdown",
            max_age=timedelta(hours=6),
            min_debounce=timedelta(seconds=0),
            settings=cfg,
        )
    except Exception as exc:
        log_event(logger, logging.ERROR, "Shutdown backup failed", error=str(exc))


def start_scheduler(settings: Settings | None = None) -> AsyncIOScheduler | None:
    global _scheduler
    cfg = settings or get_settings()
    if cfg.app_env == "test":
        return None
    if _scheduler is not None and _scheduler.running:
        return _scheduler

    sched = AsyncIOScheduler()
    sched.add_job(_job_nightly_backup, "cron", hour=2, minute=0, id="nightly_backup", replace_existing=True)
    sched.add_job(_job_backup_if_dirty, "interval", minutes=5, id="dirty_backup", replace_existing=True)
    sched.add_job(_job_trash_purge, "cron", hour=3, minute=0, id="trash_purge", replace_existing=True)
    sched.add_job(_job_digest_tick, "interval", minutes=15, id="digest_tick", replace_existing=True)
    sched.add_job(_job_retry_enrichments, "interval", seconds=60, id="retry_enrichments", replace_existing=True)
    sched.add_job(_job_auth_cleanup, "interval", hours=1, id="auth_cleanup", replace_existing=True)
    sched.add_job(_job_backup_alert_check, "interval", hours=6, id="backup_alert_check", replace_existing=True)
    sched.start()
    _scheduler = sched
    log_event(logger, logging.INFO, "In-app APScheduler started")
    return sched


def stop_scheduler() -> None:
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown(wait=False)
        _scheduler = None
