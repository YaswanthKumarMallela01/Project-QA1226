from __future__ import annotations

import asyncio
import logging
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_session_factory
from app.logging_config import log_event
from app.models import AiUsageDaily, Entity, Note, NoteChunk, NoteEntity, User
from app.services.chunking import chunk_note_text
from app.services.gemini_client import GeminiProvider, GeminiUnavailableError, get_gemini_provider

logger = logging.getLogger("qa1226.enrichment")


class DailyAiCapExceeded(GeminiUnavailableError):
    pass


class NoteProgressBus:
    """In-process pub/sub for SSE capture progress updates per note_id."""

    def __init__(self) -> None:
        self._history: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._queues: dict[str, list[asyncio.Queue[dict[str, Any] | None]]] = defaultdict(list)

    def publish(self, note_id: str, event: dict[str, Any]) -> None:
        self._history[note_id].append(event)
        for q in list(self._queues.get(note_id, [])):
            q.put_nowait(event)

    def finish(self, note_id: str) -> None:
        for q in list(self._queues.get(note_id, [])):
            q.put_nowait(None)

    def subscribe(self, note_id: str) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any] | None]]:
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self._queues[note_id].append(q)
        return list(self._history.get(note_id, [])), q

    def unsubscribe(self, note_id: str, q: asyncio.Queue[dict[str, Any] | None]) -> None:
        if note_id in self._queues and q in self._queues[note_id]:
            self._queues[note_id].remove(q)
            if not self._queues[note_id]:
                self._queues.pop(note_id, None)


progress_bus = NoteProgressBus()


def _normalize_entity_name(value: str) -> str:
    return " ".join(value.strip().lower().split())


def cleanup_orphan_entities(db: Session, user_id: uuid.UUID) -> int:
    """Remove entities belonging to user_id that have zero remaining note_entities links."""
    linked_subq = select(NoteEntity.entity_id).where(NoteEntity.user_id == user_id)
    res = db.execute(
        delete(Entity).where(
            Entity.user_id == user_id,
            ~Entity.id.in_(linked_subq),
        )
    )
    return res.rowcount or 0


def sync_note_entities(db: Session, note: Note) -> None:
    """Rebuild NoteEntity edges for a note from its current metadata and clean up orphans."""
    db.execute(delete(NoteEntity).where(NoteEntity.note_id == note.id))

    desired: list[tuple[str, str, str]] = []  # (entity_type, name, relation)
    if note.author_or_speaker and note.author_or_speaker.strip():
        desired.append(("author", note.author_or_speaker.strip(), "authored_by"))
    if note.source_title and note.source_title.strip():
        desired.append(("source", note.source_title.strip(), "from_source"))
    for topic in note.topics or []:
        if topic and topic.strip():
            desired.append(("topic", topic.strip(), "has_topic"))

    seen_pairs: set[tuple[str, str, str]] = set()
    for etype, name, relation in desired:
        norm = _normalize_entity_name(name)
        if not norm or (etype, norm, relation) in seen_pairs:
            continue
        seen_pairs.add((etype, norm, relation))

        ent = db.execute(
            select(Entity).where(
                Entity.user_id == note.user_id,
                Entity.entity_type == etype,
                Entity.normalized_name == norm,
            )
        ).scalar_one_or_none()
        if ent is None:
            ent = Entity(
                user_id=note.user_id,
                entity_type=etype,
                name=name[:200],
                normalized_name=norm[:200],
                extra_metadata={"source_type": note.source_type} if etype == "source" and note.source_type else {},
            )
            db.add(ent)
            db.flush()

        db.add(
            NoteEntity(
                user_id=note.user_id,
                note_id=note.id,
                entity_id=ent.id,
                relation=relation,
            )
        )

    db.flush()
    cleanup_orphan_entities(db, note.user_id)


def check_and_consume_ai_call(
    db: Session,
    user: User,
    *,
    calls: int = 1,
    settings: Settings | None = None,
) -> None:
    cfg = settings or get_settings()
    try:
        tz = ZoneInfo(user.timezone or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    local_today = datetime.now(tz).date()

    # Ensure row exists
    stmt = (
        pg_insert(AiUsageDaily)
        .values(user_id=user.id, local_date=local_today, call_count=0)
        .on_conflict_do_nothing(index_elements=["user_id", "local_date"])
    )
    db.execute(stmt)
    usage = db.execute(
        select(AiUsageDaily)
        .where(AiUsageDaily.user_id == user.id, AiUsageDaily.local_date == local_today)
        .with_for_update()
    ).scalar_one()

    if usage.call_count + calls > cfg.daily_ai_call_cap:
        raise DailyAiCapExceeded(
            f"Daily AI call cap ({cfg.daily_ai_call_cap}) reached for today; note stays saved and will retry later."
        )
    usage.call_count += calls
    db.flush()


def note_to_dict(note: Note, tz_name: str = "UTC") -> dict[str, Any]:
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    created_local = note.created_at.astimezone(tz).isoformat()
    updated_local = note.updated_at.astimezone(tz).isoformat() if note.updated_at else None
    return {
        "id": str(note.id),
        "raw_text": note.raw_text,
        "raw_checksum": note.raw_checksum,
        "version": note.version,
        "enrichment_status": note.enrichment_status,
        "enrichment_error": note.enrichment_error,
        "title": note.title,
        "summary": note.summary,
        "note_type": note.note_type,
        "author_or_speaker": note.author_or_speaker,
        "source_title": note.source_title,
        "source_type": note.source_type,
        "topics": note.topics or [],
        "tags": note.tags or [],
        "importance": note.importance,
        "importance_reason": note.importance_reason,
        "is_pinned": note.is_pinned,
        "manual_overrides": note.manual_overrides or [],
        "created_at": note.created_at.isoformat(),
        "created_at_local": created_local,
        "updated_at": note.updated_at.isoformat() if note.updated_at else None,
        "updated_at_local": updated_local,
        "deleted_at": note.deleted_at.isoformat() if note.deleted_at else None,
    }


def enrich_note(
    db: Session,
    note_id: uuid.UUID,
    *,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    emit_progress: bool = False,
    skip_extraction: bool = False,
) -> Note:
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    nid = str(note_id)

    note = db.execute(select(Note).where(Note.id == note_id)).scalar_one_or_none()
    if note is None or note.deleted_at is not None:
        raise ValueError(f"Note {note_id} not found or in trash.")
    user = db.execute(select(User).where(User.id == note.user_id)).scalar_one()

    def emit(stage: str, status: str, **extra: Any) -> None:
        if emit_progress:
            progress_bus.publish(nid, {"stage": stage, "status": status, "note_id": nid, **extra})

    try:
        emit("Saving", "completed")
        note.enrichment_status = "processing"
        db.commit()

        # Ensure chunks exist
        chunks = db.execute(
            select(NoteChunk).where(NoteChunk.note_id == note.id).order_by(NoteChunk.chunk_index)
        ).scalars().all()
        if not chunks:
            pieces = chunk_note_text(note.raw_text)
            for idx, piece in enumerate(pieces):
                c = NoteChunk(
                    note_id=note.id,
                    user_id=note.user_id,
                    chunk_index=idx,
                    chunk_text=piece,
                )
                db.add(c)
            db.commit()
            chunks = db.execute(
                select(NoteChunk).where(NoteChunk.note_id == note.id).order_by(NoteChunk.chunk_index)
            ).scalars().all()

        # Stage: Embedding
        emit("Embedding", "in_progress")
        for chunk in chunks:
            check_and_consume_ai_call(db, user, calls=1, settings=cfg)
            vec, model_name, dim = gem.embed_text(chunk.chunk_text, task_type="RETRIEVAL_DOCUMENT")
            chunk.embedding = vec
            chunk.embedding_model = model_name
            chunk.embedding_dim = dim
        db.commit()
        emit("Embedding", "completed")

        # Stage: Extracting details (respecting manual_overrides!)
        if not skip_extraction:
            emit("Extracting details", "in_progress")
            check_and_consume_ai_call(db, user, calls=1, settings=cfg)
            extracted = gem.extract_note_metadata(note.raw_text)
            overrides = set(note.manual_overrides or [])

            if "title" not in overrides:
                note.title = extracted.title
            if "summary" not in overrides:
                note.summary = extracted.summary
            if "note_type" not in overrides:
                note.note_type = extracted.note_type
            if "author_or_speaker" not in overrides:
                note.author_or_speaker = extracted.author_or_speaker
            if "source_title" not in overrides:
                note.source_title = extracted.source_title
            if "source_type" not in overrides:
                note.source_type = extracted.source_type
            if "topics" not in overrides:
                note.topics = extracted.topics
            if "tags" not in overrides:
                note.tags = extracted.tags
            if "importance" not in overrides:
                note.importance = extracted.importance
            if "importance_reason" not in overrides:
                note.importance_reason = extracted.importance_reason

            db.commit()
            emit("Extracting details", "completed")

        # Stage: Linking to memory map
        emit("Linking to your memory map", "in_progress")
        sync_note_entities(db, note)
        note.enrichment_status = "completed"
        note.enrichment_error = None
        note.next_retry_at = None
        db.commit()
        emit("Linking to your memory map", "completed")

        emit(
            "Stored",
            "completed",
            enrichment_status="completed",
            note=note_to_dict(note, user.timezone),
        )
        return note

    except GeminiUnavailableError as exc:
        db.rollback()
        note = db.execute(select(Note).where(Note.id == note_id)).scalar_one()
        user = db.execute(select(User).where(User.id == note.user_id)).scalar_one()
        note.enrichment_status = "pending"
        note.enrichment_attempts += 1
        backoff_seconds = min(3600, 30 * (2 ** min(note.enrichment_attempts, 7)))
        note.next_retry_at = datetime.now(timezone.utc) + timedelta(seconds=backoff_seconds)
        note.enrichment_error = str(exc)[:400]
        db.commit()

        log_event(
            logger,
            logging.WARNING,
            "Gemini unavailable during enrichment; raw note stays safely stored",
            note_id=nid,
            attempts=note.enrichment_attempts,
            error=str(exc)[:200],
        )
        emit(
            "Stored",
            "completed",
            enrichment_status="pending",
            message="Details pending — your note is safely saved and will enrich automatically.",
            note=note_to_dict(note, user.timezone),
        )
        return note
    finally:
        if emit_progress:
            progress_bus.finish(nid)


def run_enrichment_background(note_id: uuid.UUID, skip_extraction: bool = False) -> None:
    factory = get_session_factory()
    db = factory()
    try:
        enrich_note(db, note_id, emit_progress=True, skip_extraction=skip_extraction)
    except Exception as exc:
        log_event(logger, logging.ERROR, "Unexpected enrichment background error", note_id=str(note_id), error=str(exc))
    finally:
        db.close()


def retry_pending_enrichments(limit: int = 10) -> int:
    factory = get_session_factory()
    db = factory()
    processed = 0
    try:
        now = datetime.now(timezone.utc)
        pending_ids = db.execute(
            select(Note.id)
            .where(
                Note.deleted_at.is_(None),
                Note.enrichment_status.in_(["pending", "failed"]),
                (Note.next_retry_at.is_(None) | (Note.next_retry_at <= now)),
            )
            .order_by(Note.created_at.asc())
            .limit(limit)
        ).scalars().all()
        for nid in pending_ids:
            enrich_note(db, nid, emit_progress=False)
            processed += 1
    finally:
        db.close()
    return processed
