from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, require_csrf
from app.models import User
from app.services.enrichment import note_to_dict
from app.services.map import build_memory_map
from app.services.notes import NoteServiceError, edit_note_details, get_user_note

router = APIRouter(prefix="/api", tags=["map"])


class PinRequest(BaseModel):
    is_pinned: bool
    expected_version: int | None = Field(default=None, ge=1)


@router.get("/map")
def get_memory_map(
    author: str | None = Query(default=None),
    source: str | None = Query(default=None),
    topic: str | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    view: str = Query(default="clustered"),
    topic_hubs: bool = Query(default=False),
    max_nodes: int = Query(default=32, ge=12, le=80),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return build_memory_map(
        db,
        user,
        author_filter=author,
        source_filter=source,
        topic_filter=topic,
        date_from=date_from,
        date_to=date_to,
        view_mode=view,
        include_topics=topic_hubs,
        max_nodes=max_nodes,
    )


@router.post("/notes/{note_id}/pin")
def toggle_pin(
    note_id: uuid.UUID,
    payload: PinRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        current = get_user_note(db, user.id, note_id, include_deleted=False)
        expected = payload.expected_version if payload.expected_version is not None else current.version
        note = edit_note_details(
            db,
            user,
            note_id,
            expected_version=expected,
            updates={"is_pinned": payload.is_pinned},
        )
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {"note": note_to_dict(note, user.timezone)}
