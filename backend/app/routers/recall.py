from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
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


@router.post("")
def recall_memories(
    payload: RecallRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    note_uuid: uuid.UUID | None = None
    if payload.scope_note_id:
        try:
            note_uuid = uuid.UUID(payload.scope_note_id)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid scope_note_id.") from exc

    res = answer_recall_query(
        db,
        user,
        payload.query.strip(),
        allow_general_knowledge=payload.allow_general_knowledge,
        scope_type=payload.scope_type,
        scope_value=payload.scope_value,
        scope_note_id=note_uuid,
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
    return {**res, "history_item": history_item}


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
