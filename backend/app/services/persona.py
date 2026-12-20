from __future__ import annotations

import asyncio
import logging
import threading
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_session_factory
from app.logging_config import log_event
from app.models import Note, PersonaRevision, User
from app.services.enrichment import DailyAiCapExceeded, check_and_consume_ai_call
from app.services.gemini_client import GeminiProvider, GeminiUnavailableError, get_gemini_provider, is_http_url

logger = logging.getLogger("qa1226.persona")

PERSONA_STAGES = (
    "Loading baseline",
    "Analyzing memory",
    "Synthesizing persona",
    "Saving portrait",
)


class PersonaProgressBus:
    """In-process pub/sub + coalescing guard for live About Me persona synthesis per user."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._history: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._queues: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any] | None]]]] = (
            defaultdict(list)
        )
        self._active_users: set[str] = set()
        self._pending_dirty: dict[str, uuid.UUID | None] = {}
        self._pending_batch_ids: dict[str, list[uuid.UUID]] = {}
        self._threads: dict[str, threading.Thread] = {}

    def try_claim_or_queue(
        self,
        uid: str,
        note_id: uuid.UUID | None,
        *,
        batch_note_ids: list[uuid.UUID] | None = None,
    ) -> bool:
        with self._lock:
            if uid in self._active_users:
                # Coalesce rapid single or batch approvals without losing approved note IDs
                self._pending_dirty[uid] = note_id
                existing = self._pending_batch_ids.get(uid, [])
                add_ids = list(batch_note_ids or ([note_id] if note_id is not None else []))
                merged = list(dict.fromkeys([*existing, *add_ids]))
                if merged:
                    self._pending_batch_ids[uid] = merged
                return False
            self._active_users.add(uid)
            self._pending_dirty.pop(uid, None)
            self._pending_batch_ids.pop(uid, None)
            self._history[uid] = []
            return True

    def pop_pending_dirty(self, uid: str) -> tuple[bool, uuid.UUID | None, list[uuid.UUID] | None]:
        with self._lock:
            if uid in self._pending_dirty:
                nid = self._pending_dirty.pop(uid)
                batch_ids = self._pending_batch_ids.pop(uid, None)
                self._history[uid] = []
                return True, nid, batch_ids
            self._active_users.discard(uid)
            return False, None, None

    def register_thread(self, uid: str, thread: threading.Thread) -> None:
        with self._lock:
            self._threads[uid] = thread

    def unregister_thread(self, uid: str, thread: threading.Thread) -> None:
        with self._lock:
            if self._threads.get(uid) is thread:
                self._threads.pop(uid, None)

    def wait_all(self, timeout: float = 3.0) -> None:
        deadline = time.monotonic() + timeout
        while True:
            with self._lock:
                active_threads = [t for t in self._threads.values() if t.is_alive()]
            if not active_threads:
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            for t in active_threads:
                t.join(timeout=max(0.05, min(0.5, remaining)))
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return

    def is_running(self, uid: str) -> bool:
        with self._lock:
            return uid in self._active_users

    def publish(self, uid: str, event: dict[str, Any]) -> None:
        with self._lock:
            hist = self._history[uid]
            if (
                event.get("ephemeral_delta")
                and hist
                and hist[-1].get("ephemeral_delta")
                and hist[-1].get("stage") == event.get("stage")
            ):
                hist[-1] = event
            else:
                hist.append(event)
            if len(hist) > 120:
                del hist[:-120]
            subscribers = list(self._queues.get(uid, []))
        for loop, q in subscribers:
            try:
                loop.call_soon_threadsafe(q.put_nowait, event)
            except RuntimeError:
                pass

    def finish(self, uid: str) -> None:
        with self._lock:
            subscribers = list(self._queues.get(uid, []))
        for loop, q in subscribers:
            try:
                loop.call_soon_threadsafe(q.put_nowait, None)
            except RuntimeError:
                pass

    def subscribe(self, uid: str) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any] | None]]:
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()
        with self._lock:
            self._queues[uid].append((loop, q))
            hist = list(self._history.get(uid, []))
        return hist, q

    def unsubscribe(self, uid: str, q: asyncio.Queue[dict[str, Any] | None]) -> None:
        with self._lock:
            if uid in self._queues:
                self._queues[uid] = [(lp, item) for lp, item in self._queues[uid] if item is not q]
                if not self._queues[uid]:
                    self._queues.pop(uid, None)


persona_bus = PersonaProgressBus()


def _format_local_dt(dt: datetime | None, tz_name: str) -> str | None:
    if dt is None:
        return None
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    return dt.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z")


def list_persona_revisions(db: Session, user_id: uuid.UUID, tz_name: str, limit: int = 12) -> list[dict[str, Any]]:
    rows = db.execute(
        select(PersonaRevision)
        .where(PersonaRevision.user_id == user_id)
        .order_by(PersonaRevision.created_at.desc())
        .limit(limit)
    ).scalars().all()
    return [
        {
            "id": str(r.id),
            "about_me_text": r.about_me_text,
            "source_note_id": str(r.source_note_id) if r.source_note_id else None,
            "change_reason": r.change_reason,
            "model_used": r.model_used,
            "created_at": r.created_at.isoformat(),
            "created_at_local": _format_local_dt(r.created_at, tz_name),
        }
        for r in rows
    ]


def list_pending_persona_notes(db: Session, user_id: uuid.UUID, tz_name: str, limit: int = 20) -> list[dict[str, Any]]:
    rows = db.execute(
        select(Note)
        .where(
            Note.user_id == user_id,
            Note.deleted_at.is_(None),
            Note.enrichment_status == "completed",
            Note.persona_status == "pending",
        )
        .order_by(Note.created_at.desc())
        .limit(limit)
    ).scalars().all()
    return [
        {
            "id": str(n.id),
            "title": n.title or (n.raw_text[:52] + ("..." if len(n.raw_text) > 52 else "")),
            "summary": n.summary or "",
            "excerpt": n.raw_text[:180] + ("..." if len(n.raw_text) > 180 else ""),
            "note_type": n.note_type or "thought",
            "author_or_speaker": n.author_or_speaker,
            "source_title": n.source_title,
            "source_url": n.source_url,
            "created_at": n.created_at.isoformat(),
            "created_at_local": _format_local_dt(n.created_at, tz_name),
        }
        for n in rows
    ]


def _ensure_owner_name_included(text: str, owner_name: str) -> str:
    """Guarantee the user's name appears naturally at least once in About Me."""
    cleaned_bio = (text or "").strip()
    clean_name = " ".join((owner_name or "").strip().split())
    if not cleaned_bio or not clean_name:
        return cleaned_bio
    low_bio = cleaned_bio.lower()
    first_token = clean_name.split()[0].lower()
    if clean_name.lower() in low_bio or (len(first_token) >= 2 and first_token in low_bio):
        return cleaned_bio
    return f"My name is {clean_name}.\n\n{cleaned_bio}"


_MEDIA_NOTE_TYPES = {"podcast-note", "book-note", "movie-note", "video-note", "quote", "excerpt"}
_MEDIA_SOURCE_TYPES = {"podcast", "movie", "series", "book", "video", "article", "conversation"}


def _is_owner_authored(note: Note, owner_name: str) -> bool:
    owner_norm = " ".join((owner_name or "").strip().lower().split())
    author_norm = " ".join((note.author_or_speaker or "").strip().lower().split())
    return bool(
        not author_norm or (owner_norm and (author_norm == owner_norm or owner_norm in author_norm))
    )


def _extract_media_highlights(notes: list[Note], owner_name: str, limit: int = 12) -> list[str]:
    """Summarize distinct non-self podcasts, movies, books, videos, and speakers across all approved notes."""
    highlights: list[str] = []
    seen: set[str] = set()
    # Favor higher-importance and newest notes first so the most exciting media surfaces cleanly
    ordered = sorted(
        notes,
        key=lambda n: (int(n.importance or 3), n.created_at),
        reverse=True,
    )
    for n in ordered:
        owner_authored = _is_owner_authored(n, owner_name)
        ntype = (n.note_type or "").strip().lower()
        stype = (n.source_type or "").strip().lower()
        is_media = (ntype in _MEDIA_NOTE_TYPES) or (stype in _MEDIA_SOURCE_TYPES) or (not owner_authored)
        if not is_media:
            continue
        label_kind = stype or ntype.replace("-note", "") or "media"
        raw_source = (n.source_title or "").strip()
        human_source = raw_source if (raw_source and not is_http_url(raw_source)) else ""
        human_title = (n.title or "").strip()
        author = (n.author_or_speaker or "").strip()
        primary = human_source or human_title or author
        if not primary:
            continue
        dedupe_key = f"{label_kind}:{primary.lower()}:{author.lower()}"
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        parts = [f'{label_kind}: "{primary}"']
        if human_source and human_title and human_title.lower() != human_source.lower():
            parts.append(f'note "{human_title}"')
        if author and not owner_authored:
            parts.append(f"by/with {author}")
        highlights.append(" — ".join(parts))
        if len(highlights) >= limit:
            break
    return highlights


def _serialize_note_for_persona(
    note: Note,
    owner_name: str,
    tz_name: str,
    *,
    max_raw_chars: int | None = None,
) -> dict[str, Any]:
    is_owner_note = _is_owner_authored(note, owner_name)
    raw_text = (note.raw_text or "").strip()
    if max_raw_chars is not None and len(raw_text) > max_raw_chars:
        head_len = max(160, int(max_raw_chars * 0.65))
        tail_len = max(80, max_raw_chars - head_len - 18)
        raw_text = f"{raw_text[:head_len].rstrip()}\n...[excerpt]...\n{raw_text[-tail_len:].lstrip()}"
    raw_source = (note.source_title or "").strip()
    human_source = raw_source if (raw_source and not is_http_url(raw_source)) else ""
    return {
        "id": str(note.id),
        "title": (note.title or "").strip(),
        "summary": (note.summary or "").strip(),
        "raw_text": raw_text,
        "note_type": note.note_type or "thought",
        "source_type": (note.source_type or "").strip(),
        "author_or_speaker": note.author_or_speaker or owner_name or "Self",
        "source_title": human_source,
        "is_owner_authored": is_owner_note,
        "saved_at": _format_local_dt(note.created_at, tz_name) or note.created_at.isoformat(),
    }


def _pack_notes_for_full_synthesis(
    active_notes_desc: list[Note],
    owner_name: str,
    tz_name: str,
    *,
    total_char_budget: int = 16000,
    max_notes: int = 60,
) -> list[dict[str, Any]]:
    """
    Pack ALL approved notes chronologically (newest prioritized if > max_notes) into `total_char_budget`
    so long notes never silently push newer notes or podcasts out of the prompt.
    """
    subset = list(reversed(active_notes_desc[:max_notes]))
    if not subset:
        return []
    raw_total = sum(len((n.raw_text or "").strip()) for n in subset)
    if raw_total <= total_char_budget:
        return [_serialize_note_for_persona(n, owner_name, tz_name) for n in subset]

    # Allocate a fair share to every note so zero notes are dropped
    per_note_cap = max(240, total_char_budget // len(subset))
    # Give extra room to shorter notes' unused budget by doing one redistribution pass
    budgets = {n.id: min(len((n.raw_text or "").strip()), per_note_cap) for n in subset}
    leftover = total_char_budget - sum(budgets.values())
    over_notes = [n for n in subset if len((n.raw_text or "").strip()) > budgets[n.id]]
    while leftover > 0 and over_notes:
        share = max(1, leftover // len(over_notes))
        next_over: list[Note] = []
        used_now = 0
        for n in over_notes:
            need = len((n.raw_text or "").strip()) - budgets[n.id]
            give = min(need, share, leftover - used_now)
            if give > 0:
                budgets[n.id] += give
                used_now += give
            if budgets[n.id] < len((n.raw_text or "").strip()):
                next_over.append(n)
        if used_now == 0:
            break
        leftover -= used_now
        over_notes = next_over

    return [
        _serialize_note_for_persona(n, owner_name, tz_name, max_raw_chars=budgets[n.id])
        for n in subset
    ]


def update_user_persona(
    db: Session,
    user_id: uuid.UUID,
    *,
    trigger_note_id: uuid.UUID | None = None,
    batch_note_ids: list[uuid.UUID] | None = None,
    rebuild_all: bool = False,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    emit_progress: bool = True,
) -> User:
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    uid = str(user_id)
    active_provider = cfg.active_ai_provider
    active_model = cfg.active_chat_model
    run_t0 = time.monotonic()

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
        if not emit_progress:
            return
        payload: dict[str, Any] = {
            "stage": stage,
            "status": status,
            "provider": active_provider,
            "model": active_model,
            "elapsed_ms": elapsed_ms(),
            **extra,
        }
        if detail:
            payload["detail"] = detail
        if trace_line:
            payload["trace_line"] = trace_line
        if ephemeral_delta:
            payload["ephemeral_delta"] = True
        persona_bus.publish(uid, payload)

    user = db.execute(select(User).where(User.id == user_id)).scalar_one()
    active_notes = list(
        db.execute(
            select(Note)
            .where(
                Note.user_id == user.id,
                Note.deleted_at.is_(None),
                Note.persona_status != "skipped",
            )
            .order_by(Note.created_at.desc())
        ).scalars().all()
    )

    if not active_notes:
        user.about_me_status = "idle"
        user.about_me_error = None
        db.commit()
        emit(
            "Loading baseline",
            "completed",
            "No saved notes yet — capture your first memory to craft About Me.",
            trace_line="[persona] 0 active notes; skipping synthesis",
        )
        emit(
            "Saving portrait",
            "completed",
            "Waiting for first captured note.",
            about_me=user.about_me,
            about_me_status="idle",
            about_me_updated_at=user.about_me_updated_at.isoformat() if user.about_me_updated_at else None,
            revisions=[],
        )
        return user

    existing_bio = (user.about_me or "").strip()
    clean_batch_ids = list(dict.fromkeys(batch_note_ids or []))
    if rebuild_all or not existing_bio:
        mode = "initial"
    elif len(clean_batch_ids) >= 2:
        mode = "batch"
    else:
        mode = "incremental"

    emit(
        "Loading baseline",
        "in_progress",
        "Reading current About Me baseline and active memories..."
        if mode == "incremental"
        else (
            f"Merging current About Me with {len(clean_batch_ids)} newly approved pending note(s)..."
            if mode == "batch"
            else f"Preparing initial synthesis across {len(active_notes)} active note(s)..."
        ),
        trace_line=f"[postgres] Loading user persona baseline (mode={mode}, existing_chars={len(existing_bio)}, notes={len(active_notes)})",
        phase="loading",
    )

    target_trigger_note: Note | None = None
    media_highlights = _extract_media_highlights(active_notes, user.name or "")
    if mode == "initial":
        notes_payload = _pack_notes_for_full_synthesis(
            active_notes,
            user.name or "",
            user.timezone,
            total_char_budget=16000,
            max_notes=60,
        )
        change_reason = "manual_rebuild" if rebuild_all else "initial_synthesis"
    elif mode == "batch":
        id_set = set(clean_batch_ids)
        batch_notes_desc = [n for n in active_notes if n.id in id_set]
        if not batch_notes_desc:
            batch_notes_desc = active_notes
        notes_payload = _pack_notes_for_full_synthesis(
            batch_notes_desc,
            user.name or "",
            user.timezone,
            total_char_budget=16000,
            max_notes=60,
        )
        target_trigger_note = batch_notes_desc[0]
        change_reason = "batch_approve"
    else:
        single_id = trigger_note_id or (clean_batch_ids[0] if clean_batch_ids else None)
        if single_id is not None:
            target_trigger_note = next((n for n in active_notes if n.id == single_id), None)
        if target_trigger_note is None:
            target_trigger_note = active_notes[0]
        notes_payload = [_serialize_note_for_persona(target_trigger_note, user.name or "", user.timezone)]
        change_reason = "incremental_capture"

    user.about_me_status = "processing"
    user.about_me_error = None
    db.commit()

    emit(
        "Loading baseline",
        "completed",
        f"Baseline ready ({len(existing_bio)} chars) · {len(notes_payload)} note(s) queued.",
        trace_line=f"[baseline] Loaded {len(notes_payload)} note(s) for {mode} character synthesis",
    )
    emit(
        "Analyzing memory",
        "completed",
        f"Distinguished first-person owner reflections vs quoted authors ({sum(1 for n in notes_payload if n['is_owner_authored'])} personal / {len(notes_payload)} total).",
        trace_line="[attribution] Separated self-authored thoughts from external quotes/sources",
    )

    current_stage = "Synthesizing persona"
    emit(
        current_stage,
        "in_progress",
        f"Streaming character synthesis via {active_model}...",
        trace_line=f"[{active_provider}] POST /api/chat model={active_model} mode={mode} stream=true",
        phase="connect",
    )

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
            trace_msg = f"[{active_provider}] Streaming inference started on {active_model} (persona={mode})"
            is_delta = False
        elif phase == "thinking" and last_phase_logged != "thinking":
            last_phase_logged = "thinking"
            trace_msg = f"[{active_provider}] Reflecting on character themes & narrative..."
            is_delta = False
        elif phase == "generating" and last_phase_logged != "generating":
            last_phase_logged = "generating"
            trace_msg = f"[{active_provider}] Writing simple first-person About Me stream..."
            is_delta = False
        elif phase == "done":
            last_phase_logged = "done"
            trace_msg = (
                f"[{active_provider}] done_reason={ev.get('done_reason', 'stop')} · "
                f"prompt_tok={ev.get('prompt_eval_count', 0)} · eval_tok={tokens} · "
                f"speed={tok_s:.1f} tok/s · eval={ev.get('eval_ms', inf_ms)}ms"
            )
            is_delta = False

        detail_msg = (
            f"{active_model} reasoning ({round(inf_ms / 1000, 1)}s · {tokens} tok)..."
            if phase == "thinking"
            else f"{active_model} crafting portrait ({tokens} tok · {tok_s:.1f} tok/s · {round(inf_ms / 1000, 1)}s)..."
            if phase == "generating"
            else f"Connecting to {active_provider} ({active_model})..."
            if phase == "connect"
            else f"Persona synthesis complete ({tokens} tokens · {tok_s:.1f} tok/s)."
        )
        emit(
            current_stage,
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
        )

    try:
        synth_t0 = time.monotonic()
        check_and_consume_ai_call(db, user, calls=1, settings=cfg)
        result = gem.synthesize_persona_stream(
            owner_name=(user.name or "").strip(),
            existing_about_me=existing_bio,
            notes=notes_payload,
            mode=mode,
            media_highlights=media_highlights,
            on_event=on_model_event,
        )
        synth_ms = int((time.monotonic() - synth_t0) * 1000)

        new_bio = _ensure_owner_name_included((result.about_me or "").strip(), user.name or "")
        if not new_bio:
            raise GeminiUnavailableError("Gemma 4 returned an empty About Me portrait.")

        emit(
            current_stage,
            "completed",
            result.evolution_summary or f"About Me updated in {round(synth_ms / 1000, 1)}s.",
            trace_line=f"[schema] Validated PersonaSynthesisSchema in {synth_ms}ms ({len(new_bio)} chars)",
            stage_ms=synth_ms,
        )

        current_stage = "Saving portrait"
        emit(
            current_stage,
            "in_progress",
            "Archiving previous revision & committing updated About Me to PostgreSQL...",
            trace_line="[postgres] INSERT persona_revisions + UPDATE users.about_me...",
        )

        now_dt = datetime.now(timezone.utc)
        user.about_me = new_bio
        user.about_me_updated_at = now_dt
        user.about_me_status = "completed"
        user.about_me_error = None
        user.about_me_model = active_model
        user.updated_at = now_dt

        rev = PersonaRevision(
            user_id=user.id,
            about_me_text=new_bio,
            source_note_id=target_trigger_note.id if target_trigger_note else None,
            change_reason=change_reason,
            model_used=active_model,
        )
        db.add(rev)
        db.commit()
        db.refresh(user)

        revs = list_persona_revisions(db, user.id, user.timezone, limit=12)
        total_ms = elapsed_ms()
        emit(
            current_stage,
            "completed",
            f"Portrait saved & immutable revision recorded ({round(total_ms / 1000, 1)}s total).",
            trace_line=f"[done] Portrait updated in {round(total_ms / 1000, 2)}s (zero external API calls)",
            about_me=user.about_me,
            about_me_status=user.about_me_status,
            about_me_updated_at=user.about_me_updated_at.isoformat() if user.about_me_updated_at else None,
            about_me_model=user.about_me_model,
            revisions=revs,
        )
        return user

    except (GeminiUnavailableError, DailyAiCapExceeded) as exc:
        db.rollback()
        user = db.execute(select(User).where(User.id == user_id)).scalar_one()
        user.about_me_status = "failed"
        user.about_me_error = str(exc)[:300]
        db.commit()
        log_event(
            logger,
            logging.WARNING,
            "Persona synthesis paused; previous about_me safely preserved",
            user_id=uid,
            error=str(exc)[:200],
        )
        emit(
            current_stage,
            "failed",
            f"Persona update paused ({str(exc)[:140]}). Previous About Me preserved.",
            trace_line=f"[warn] {current_stage} paused: {str(exc)[:140]}",
        )
        emit(
            "Saving portrait",
            "pending",
            "Previous portrait preserved; you can rebuild anytime from Profile.",
            about_me=user.about_me,
            about_me_status="failed",
            about_me_error=user.about_me_error,
        )
        return user
    except Exception as exc:
        db.rollback()
        try:
            user = db.execute(select(User).where(User.id == user_id)).scalar_one()
            user.about_me_status = "failed"
            user.about_me_error = str(exc)[:300]
            db.commit()
        except Exception:
            pass
        log_event(logger, logging.ERROR, "Unexpected persona update error", user_id=uid, error=str(exc))
        emit(
            current_stage,
            "failed",
            f"Persona update error: {str(exc)[:140]}",
            trace_line=f"[error] {str(exc)[:140]}",
            about_me_status="failed",
        )
        return user


def _run_persona_worker(
    user_id: uuid.UUID,
    initial_note_id: uuid.UUID | None,
    initial_batch_ids: list[uuid.UUID] | None,
    rebuild_all: bool,
) -> None:
    uid = str(user_id)
    current_note_id = initial_note_id
    current_batch_ids = list(initial_batch_ids or [])
    first_pass = True
    try:
        while True:
            factory = get_session_factory()
            db = factory()
            try:
                update_user_persona(
                    db,
                    user_id,
                    trigger_note_id=current_note_id,
                    batch_note_ids=current_batch_ids or None,
                    rebuild_all=rebuild_all and first_pass,
                    emit_progress=True,
                )
            finally:
                db.close()

            first_pass = False
            persona_bus.finish(uid)
            has_more, next_note_id, next_batch_ids = persona_bus.pop_pending_dirty(uid)
            if not has_more:
                break
            current_note_id = next_note_id
            current_batch_ids = list(next_batch_ids or [])
    finally:
        persona_bus.unregister_thread(uid, threading.current_thread())


def schedule_persona_update_background(
    user_id: uuid.UUID,
    *,
    trigger_note_id: uuid.UUID | None = None,
    batch_note_ids: list[uuid.UUID] | None = None,
    rebuild_all: bool = False,
) -> bool:
    uid = str(user_id)
    claimed = persona_bus.try_claim_or_queue(uid, trigger_note_id, batch_note_ids=batch_note_ids)
    if not claimed:
        return False
    th = threading.Thread(
        target=_run_persona_worker,
        args=(user_id, trigger_note_id, list(batch_note_ids or []), rebuild_all),
        name=f"qa1226-persona-{uid[:8]}",
        daemon=True,
    )
    persona_bus.register_thread(uid, th)
    th.start()
    return True
