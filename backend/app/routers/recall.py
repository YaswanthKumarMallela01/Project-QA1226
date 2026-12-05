from __future__ import annotations

import asyncio
import json
import time as pytime
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db, get_session_factory
from app.deps import get_current_user, require_csrf
from app.models import Note, User
from app.services.retrieval import (
    answer_recall_query,
    clear_recall_history,
    delete_recall_history_item,
    list_recall_history,
    record_recall_history,
)

router = APIRouter(prefix="/api/recall", tags=["recall"])


class RecallRequest(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    allow_general_knowledge: bool = False
    mode: str = Field(default="auto")
    scope_type: str | None = None
    scope_value: str | None = None
    scope_note_id: str | None = None
    scope_label: str | None = None


def _derive_scope_fields(
    db: Session,
    user: User,
    payload: RecallRequest,
    note_uuid: uuid.UUID | None,
) -> tuple[str, str, str | None, str | None, str | None]:
    scope_mode = "all"
    selected_author: str | None = None
    extra_scope_type: str | None = None
    extra_scope_value: str | None = None
    scope_label = (payload.scope_label or "").strip()

    if note_uuid is not None or payload.scope_type == "note":
        scope_mode = "note"
        if not scope_label and note_uuid is not None:
            note = db.execute(
                select(Note).where(Note.id == note_uuid, Note.user_id == user.id)
            ).scalar_one_or_none()
            if note:
                scope_label = f"Note: {note.title or note.raw_text[:32]}"
        if not scope_label:
            scope_label = "Note"
    elif payload.scope_type == "author" and payload.scope_value:
        scope_mode = "author"
        selected_author = payload.scope_value.strip()
        if not scope_label:
            scope_label = f"Author: {selected_author}"
    elif payload.scope_type and payload.scope_value:
        extra_scope_type = payload.scope_type.strip()
        extra_scope_value = payload.scope_value.strip()
        if not scope_label:
            scope_label = f"{extra_scope_type}: {extra_scope_value}"
    elif not scope_label:
        scope_label = "All memories"

    return scope_mode, scope_label, selected_author, extra_scope_type, extra_scope_value


def _parse_note_uuid(raw_id: str | None) -> uuid.UUID | None:
    if not raw_id:
        return None
    try:
        return uuid.UUID(raw_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid scope_note_id.") from exc


def _run_recall_and_save_history(
    db: Session,
    user: User,
    payload: RecallRequest,
    note_uuid: uuid.UUID | None,
    *,
    on_progress=None,
) -> dict[str, Any]:
    t0 = pytime.monotonic()
    cfg = get_settings()
    res = answer_recall_query(
        db,
        user,
        payload.query.strip(),
        allow_general_knowledge=payload.allow_general_knowledge,
        mode=payload.mode,
        scope_type=payload.scope_type,
        scope_value=payload.scope_value,
        scope_note_id=note_uuid,
        settings=cfg,
        on_progress=on_progress,
        run_t0=t0,
    )

    scope_mode, scope_label, selected_author, extra_type, extra_val = _derive_scope_fields(
        db, user, payload, note_uuid
    )
    history_item = record_recall_history(
        db,
        user,
        query=payload.query.strip(),
        scope_mode=scope_mode,
        scope_label=scope_label,
        selected_author=selected_author,
        selected_note_id=note_uuid,
        extra_scope_type=extra_type,
        extra_scope_value=extra_val,
        allow_general=payload.allow_general_knowledge,
        response_payload=res,
    )
    full_response = {**res, "history_item": history_item}
    if on_progress is not None:
        total_ms = int((pytime.monotonic() - t0) * 1000)
        on_progress(
            {
                "stage": "Complete",
                "status": "completed",
                "provider": cfg.active_ai_provider,
                "model": cfg.active_chat_model,
                "elapsed_ms": total_ms,
                "total_ms": total_ms,
                "detail": f"Recall complete in {round(total_ms / 1000, 1)}s; saved to account history.",
                "trace_line": f"[postgres] Saved RecallHistory & resolved human titles in {round(total_ms / 1000, 2)}s",
                "result": full_response,
            }
        )
    return full_response


@router.post("")
def recall_memories(
    payload: RecallRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    note_uuid = _parse_note_uuid(payload.scope_note_id)
    return _run_recall_and_save_history(db, user, payload, note_uuid)


@router.post("/stream")
async def recall_memories_stream(
    payload: RecallRequest,
    user: User = Depends(require_csrf),
):
    note_uuid = _parse_note_uuid(payload.scope_note_id)
    user_id = user.id
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def push_event(ev: dict[str, Any]) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, ev)
        except RuntimeError:
            pass

    def worker() -> None:
        factory = get_session_factory()
        worker_db = factory()
        try:
            worker_user = worker_db.execute(select(User).where(User.id == user_id)).scalar_one()
            _run_recall_and_save_history(
                worker_db,
                worker_user,
                payload,
                note_uuid,
                on_progress=push_event,
            )
        except Exception as exc:
            push_event(
                {
                    "stage": "Complete",
                    "status": "failed",
                    "detail": f"Recall failed: {str(exc)[:180]}",
                    "trace_line": f"[error] {str(exc)[:180]}",
                    "error": str(exc)[:180],
                }
            )
        finally:
            worker_db.close()
            try:
                loop.call_soon_threadsafe(queue.put_nowait, None)
            except RuntimeError:
                pass

    loop.run_in_executor(None, worker)

    async def event_stream():
        while True:
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=15.0)
            except asyncio.TimeoutError:
                yield ": keepalive\n\n"
                continue
            if ev is None:
                break
            yield f"event: progress\ndata: {json.dumps(ev)}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/history")
def get_recall_history(
    limit: int = Query(default=100, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {"items": list_recall_history(db, user, limit=limit)}


@router.delete("/history/{history_id}")
def remove_recall_history_entry(
    history_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    deleted = delete_recall_history_item(db, user, history_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Recall history entry not found.")
    return {"deleted": True}


@router.delete("/history")
def clear_all_recall_history(
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    removed = clear_recall_history(db, user)
    return {"cleared": removed}
