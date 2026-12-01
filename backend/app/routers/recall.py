from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import require_csrf
from app.models import User
from app.services.retrieval import answer_recall_query

router = APIRouter(prefix="/api/recall", tags=["recall"])


class RecallRequest(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    allow_general_knowledge: bool = False
    scope_type: str | None = None
    scope_value: str | None = None
    scope_note_id: str | None = None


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

    return answer_recall_query(
        db,
        user,
        payload.query.strip(),
        allow_general_knowledge=payload.allow_general_knowledge,
        scope_type=payload.scope_type,
        scope_value=payload.scope_value,
        scope_note_id=note_uuid,
    )
