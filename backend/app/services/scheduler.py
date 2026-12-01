from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.config import Settings, get_settings
from app.db import get_session_factory
from app.logging_config import log_event
from app.services.auth import cleanup_expired_auth_records
from app.services.backup import (
    check_offsite_configured_warning,
    create_and_verify_backup,
    maybe_alert_stale_backups,
    newest_verified_backup,
)
from app.services.digest import run_digest_tick
from app.services.enrichment import retry_pending_enrichments
from app.services.notes import purge_expired_trash

logger = logging.getLogger("qa1226.scheduler")

_scheduler: AsyncIOScheduler | None = None


def _job_nightly_backup() -> None:
    try:
        create_and_verify_backup(tier="daily")
    except Exception as exc:
        log_event(logger, logging.ERROR, "Nightly backup job failed", error=str(exc))


def _job_retry_enrichments() -> None:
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

    # Catch-up backup if newest verified backup is older than 24h (or none exists)
    now = datetime.now(timezone.utc)
    newest = newest_verified_backup(cfg)
    if newest is None or (now - newest[2]) > timedelta(hours=24):
        try:
            create_and_verify_backup(tier="daily", settings=cfg)
        except Exception as exc:
            log_event(logger, logging.ERROR, "Startup catch-up backup failed", error=str(exc))

    maybe_alert_stale_backups(cfg)
    _job_digest_tick()


def shutdown_backup_if_stale(settings: Settings | None = None) -> None:
    cfg = settings or get_settings()
    if cfg.app_env == "test":
        return
    now = datetime.now(timezone.utc)
    newest = newest_verified_backup(cfg)
    if newest is None or (now - newest[2]) > timedelta(hours=6):
        try:
            create_and_verify_backup(tier="shutdown", settings=cfg)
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
