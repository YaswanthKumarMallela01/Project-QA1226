from __future__ import annotations

import asyncio
import logging
import threading
import time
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
    """In-process pub/sub for live SSE RAG pipeline updates per note_id."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._history: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._queues: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any] | None]]]] = defaultdict(list)
        self._active_runs: set[str] = set()

    def try_claim_run(self, note_id: str) -> bool:
        with self._lock:
            if note_id in self._active_runs:
                return False
            self._active_runs.add(note_id)
            self._history[note_id] = []
            return True

    def release_run(self, note_id: str) -> None:
        with self._lock:
            self._active_runs.discard(note_id)

    def is_running(self, note_id: str) -> bool:
        with self._lock:
            return note_id in self._active_runs

    def publish(self, note_id: str, event: dict[str, Any]) -> None:
        with self._lock:
            hist = self._history[note_id]
            # Collapse consecutive token-stream deltas in replay history while preserving trace milestones
            if (
                event.get("ephemeral_delta")
                and hist
                and hist[-1].get("ephemeral_delta")
                and hist[-1].get("stage") == event.get("stage")
            ):
                hist[-1] = event
            else:
                hist.append(event)
            subscribers = list(self._queues.get(note_id, []))
        for loop, q in subscribers:
            try:
                loop.call_soon_threadsafe(q.put_nowait, event)
            except RuntimeError:
                pass

    def finish(self, note_id: str) -> None:
        with self._lock:
            subscribers = list(self._queues.get(note_id, []))
        for loop, q in subscribers:
            try:
                loop.call_soon_threadsafe(q.put_nowait, None)
            except RuntimeError:
                pass

    def subscribe(self, note_id: str) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any] | None]]:
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()
        with self._lock:
            self._queues[note_id].append((loop, q))
            hist = list(self._history.get(note_id, []))
        return hist, q

    def unsubscribe(self, note_id: str, q: asyncio.Queue[dict[str, Any] | None]) -> None:
        with self._lock:
            if note_id in self._queues:
                self._queues[note_id] = [(lp, item) for lp, item in self._queues[note_id] if item is not q]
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

    desired: list[tuple[str, str, str]] = []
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
        elif etype == "source" and note.source_type:
            existing_meta = dict(ent.extra_metadata or {})
            if existing_meta.get("source_type") != note.source_type:
                existing_meta["source_type"] = note.source_type
                ent.extra_metadata = existing_meta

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
    run_t0 = time.monotonic()

    note = db.execute(select(Note).where(Note.id == note_id)).scalar_one_or_none()
    if note is None or note.deleted_at is not None:
        raise ValueError(f"Note {note_id} not found or in trash.")
    user = db.execute(select(User).where(User.id == note.user_id)).scalar_one()

    current_stage = "Saving"
    active_provider = cfg.active_ai_provider
    active_chat_model = cfg.active_chat_model
    active_embed_model, active_vector_mode = gem.resolved_embed_model()

    def elapsed_ms() -> int:
        return int((time.monotonic() - run_t0) * 1000)

    def emit(
        stage: str,
        status: str,
        detail: str | None = None,
        *,
        trace_line: str | None = None,
        ephemeral_delta: bool = False,
        **extra: Any,
    ) -> None:
        if emit_progress:
            payload: dict[str, Any] = {
                "stage": stage,
                "status": status,
                "note_id": nid,
                "provider": active_provider,
                "model": active_chat_model,
                "elapsed_ms": elapsed_ms(),
                **extra,
            }
            if detail:
                payload["detail"] = detail
            if trace_line:
                payload["trace_line"] = trace_line
            if ephemeral_delta:
                payload["ephemeral_delta"] = True
            progress_bus.publish(nid, payload)

    try:
        emit(
            "Saving",
            "completed",
            f"Raw note committed with SHA-256 checksum ({len(note.raw_text):,} chars).",
            trace_line=f"[postgres] COMMIT notes + note_revisions (id={nid[:8]}, sha256={note.raw_checksum[:12]}..., ver={note.version})",
            checksum=note.raw_checksum[:12],
            chars=len(note.raw_text),
        )
        note.enrichment_status = "processing"
        db.commit()

        chunk_t0 = time.monotonic()
        chunks = db.execute(
            select(NoteChunk).where(NoteChunk.note_id == note.id).order_by(NoteChunk.chunk_index)
        ).scalars().all()
        if not chunks:
            pieces = chunk_note_text(note.raw_text)
            for idx, piece in enumerate(pieces):
                db.add(
                    NoteChunk(
                        note_id=note.id,
                        user_id=note.user_id,
                        chunk_index=idx,
                        chunk_text=piece,
                    )
                )
            db.commit()
            chunks = db.execute(
                select(NoteChunk).where(NoteChunk.note_id == note.id).order_by(NoteChunk.chunk_index)
            ).scalars().all()

        # Stage: Embedding
        current_stage = "Embedding"
        emit(
            "Embedding",
            "in_progress",
            f"Chunked into {len(chunks)} segment(s); generating {cfg.gemini_embed_dim}d {active_vector_mode} vector via {active_embed_model}...",
            trace_line=f"[chunker] Split raw_text into {len(chunks)} chunk(s) in {int((time.monotonic() - chunk_t0) * 1000)}ms",
            chunks=len(chunks),
            embed_model=active_embed_model,
            embed_dim=cfg.gemini_embed_dim,
        )
        emb_t0 = time.monotonic()
        final_model_name = active_embed_model
        final_dim = cfg.gemini_embed_dim
        for i, chunk in enumerate(chunks, start=1):
            check_and_consume_ai_call(db, user, calls=1, settings=cfg)
            vec, model_name, dim = gem.embed_text(chunk.chunk_text, task_type="RETRIEVAL_DOCUMENT")
            chunk.embedding = vec
            chunk.embedding_model = model_name
            chunk.embedding_dim = dim
            final_model_name = model_name
            final_dim = dim
            if len(chunks) > 1:
                emit(
                    "Embedding",
                    "in_progress",
                    f"Embedded chunk {i}/{len(chunks)} ({dim}d via {model_name})...",
                    embed_model=model_name,
                    embed_dim=dim,
                )
        db.commit()
        emb_ms = int((time.monotonic() - emb_t0) * 1000)
        emb_mode_label = "lexical hash" if final_model_name.startswith("local-ngram-") else "neural dense"
        emit(
            "Embedding",
            "completed",
            f"Embedded {len(chunks)} chunk(s) into {final_dim}d {emb_mode_label} space ({final_model_name}) in {emb_ms}ms.",
            trace_line=f"[vector] Computed & persisted {len(chunks)}x {final_dim}d {emb_mode_label} L2 vector(s) ({final_model_name}) in {emb_ms}ms",
            embed_model=final_model_name,
            embed_dim=final_dim,
            chunks=len(chunks),
            stage_ms=emb_ms,
        )

        # Stage: Extracting details (respecting manual_overrides!)
        if not skip_extraction:
            current_stage = "Extracting details"
            emit(
                "Extracting details",
                "in_progress",
                f"Connecting to {active_chat_model} ({active_provider}) for structured extraction...",
                trace_line=f"[{active_provider}] POST /api/chat model={active_chat_model} format=json_schema stream=true",
                phase="connect",
            )
            check_and_consume_ai_call(db, user, calls=1, settings=cfg)
            last_phase_logged: str | None = None

            def on_model_event(ev: dict[str, Any]) -> None:
                nonlocal last_phase_logged
                phase = str(ev.get("phase") or "generating")
                tokens = int(ev.get("tokens") or 0)
                tok_s = float(ev.get("tokens_per_sec") or 0.0)
                inf_ms = int(ev.get("elapsed_ms") or 0)
                stream_txt = str(ev.get("stream_text") or "")
                think_tail = str(ev.get("thinking_tail") or "")

                trace_msg: str | None = None
                is_delta = True
                if phase == "connect" and last_phase_logged != "connect":
                    last_phase_logged = "connect"
                    trace_msg = f"[{active_provider}] Streaming inference started on {active_chat_model} (think={ev.get('think')})"
                    is_delta = False
                elif phase == "thinking" and last_phase_logged != "thinking":
                    last_phase_logged = "thinking"
                    trace_msg = f"[{active_provider}] Model reasoning active..."
                    is_delta = False
                elif phase == "generating" and last_phase_logged != "generating":
                    last_phase_logged = "generating"
                    trace_msg = f"[{active_provider}] Emitting structured JSON tokens..."
                    is_delta = False
                elif phase == "done":
                    last_phase_logged = "done"
                    trace_msg = (
                        f"[{active_provider}] done_reason={ev.get('done_reason', 'stop')} · "
                        f"prompt_tok={ev.get('prompt_eval_count', 0)} · eval_tok={tokens} · "
                        f"speed={tok_s:.1f} tok/s · load={ev.get('load_ms', 0)}ms · eval={ev.get('eval_ms', inf_ms)}ms"
                    )
                    is_delta = False

                detail_msg = (
                    f"{active_chat_model} thinking ({round(inf_ms / 1000, 1)}s, {tokens} tok @ {tok_s:.1f} tok/s)..."
                    if phase == "thinking"
                    else f"{active_chat_model} generating JSON ({tokens} tokens · {tok_s:.1f} tok/s · {round(inf_ms / 1000, 1)}s)..."
                    if phase == "generating"
                    else f"Warming up {active_chat_model} in local memory..."
                    if phase == "connect"
                    else f"Structured extraction completed ({tokens} tokens · {tok_s:.1f} tok/s)."
                )
                emit(
                    "Extracting details",
                    "in_progress",
                    detail_msg,
                    trace_line=trace_msg,
                    ephemeral_delta=is_delta,
                    phase=phase,
                    tokens=tokens,
                    tokens_per_sec=tok_s,
                    inference_ms=inf_ms,
                    stream_text=stream_txt,
                    thinking_tail=think_tail,
                    load_ms=ev.get("load_ms"),
                    prompt_eval_count=ev.get("prompt_eval_count"),
                )

            ext_t0 = time.monotonic()
            extracted = gem.extract_note_metadata_stream(note.raw_text, on_event=on_model_event)
            ext_ms = int((time.monotonic() - ext_t0) * 1000)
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
            emit(
                "Extracting details",
                "completed",
                f"Title: {note.title or '—'} · Author: {note.author_or_speaker or 'Not mentioned'} · "
                f"Source: {note.source_title or 'Not mentioned'} · Topics: {', '.join(note.topics or []) or 'none'}",
                trace_line=f"[schema] Validated NoteExtractionSchema in {ext_ms}ms (type={note.note_type}, importance={note.importance}/5)",
                stage_ms=ext_ms,
            )

        # Stage: Linking to memory map
        current_stage = "Linking to your memory map"
        emit(
            "Linking to your memory map",
            "in_progress",
            "Linking author, source & topics to Memory Map and updating full-text + trigram indexes...",
            trace_line="[graph] Upserting Entity nodes & NoteEntity edges + GIN tsvector/pg_trgm...",
        )
        graph_t0 = time.monotonic()
        sync_note_entities(db, note)
        note.enrichment_status = "completed"
        note.enrichment_error = None
        note.next_retry_at = None
        db.commit()
        graph_ms = int((time.monotonic() - graph_t0) * 1000)
        total_ms = elapsed_ms()
        emit(
            "Linking to your memory map",
            "completed",
            "Knowledge graph nodes and hybrid search indexes updated.",
            trace_line=f"[graph] Indexed graph links & hybrid search vectors in {graph_ms}ms",
            stage_ms=graph_ms,
        )

        emit(
            "Stored",
            "completed",
            f"All embeddings, extracted details, and graph links stored ({round(total_ms / 1000, 1)}s total).",
            trace_line=f"[done] Local pipeline finished in {round(total_ms / 1000, 2)}s (zero external API calls)",
            enrichment_status="completed",
            total_ms=total_ms,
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
            "AI provider unavailable during enrichment; raw note stays safely stored",
            note_id=nid,
            provider=active_provider,
            model=active_chat_model,
            stage=current_stage,
            attempts=note.enrichment_attempts,
            error=str(exc)[:200],
        )
        emit(
            current_stage,
            "failed",
            f"AI step paused ({str(exc)[:140]}). Raw note is safely saved.",
            trace_line=f"[warn] {current_stage} paused: {str(exc)[:140]} (retry scheduled)",
        )
        emit(
            "Stored",
            "pending",
            "Details pending — your note is safely saved and queued for automatic retry.",
            trace_line="[retry] Raw note preserved; background scheduler will retry automatically",
            enrichment_status="pending",
            message="Details pending — your note is safely saved and will enrich automatically.",
            note=note_to_dict(note, user.timezone),
        )
        return note
    finally:
        if emit_progress:
            progress_bus.finish(nid)


def run_enrichment_background(note_id: uuid.UUID, skip_extraction: bool = False) -> None:
    nid = str(note_id)
    if not progress_bus.try_claim_run(nid):
        return
    factory = get_session_factory()
    db = factory()
    completed_user_id: uuid.UUID | None = None
    try:
        note = enrich_note(db, note_id, emit_progress=True, skip_extraction=skip_extraction)
        if note.enrichment_status == "completed":
            completed_user_id = note.user_id
    except Exception as exc:
        log_event(logger, logging.ERROR, "Unexpected enrichment background error", note_id=nid, error=str(exc))
    finally:
        progress_bus.release_run(nid)
        db.close()

    if completed_user_id is not None:
        from app.services.persona import schedule_persona_update_background

        schedule_persona_update_background(completed_user_id, trigger_note_id=note_id)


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
