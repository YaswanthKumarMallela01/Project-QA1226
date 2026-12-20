from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterable
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, require_csrf
from app.models import Note, User
from app.services.persona import (
    list_pending_persona_notes,
    list_persona_revisions,
    persona_bus,
    schedule_persona_update_background,
)
from app.services.security import validate_http_url

router = APIRouter(prefix="/api", tags=["profile"])


class SocialLinkItem(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    url: str = Field(min_length=4, max_length=500)


class ProfileUpdateRequest(BaseModel):
    name: str = Field(default="", max_length=120)
    about_me: str | None = Field(default=None, max_length=4000)
    social_links: list[SocialLinkItem] = Field(default_factory=list, max_length=15)


def _profile_payload(db: Session, user: User) -> dict:
    uid = str(user.id)
    updating = persona_bus.is_running(uid) or user.about_me_status == "processing"
    pending_notes = list_pending_persona_notes(db, user.id, user.timezone, limit=20)
    return {
        "email": user.email,
        "name": user.name,
        "about_me": user.about_me,
        "about_me_status": "processing" if updating else (user.about_me_status or "idle"),
        "about_me_updated_at": user.about_me_updated_at.isoformat() if user.about_me_updated_at else None,
        "about_me_error": user.about_me_error,
        "about_me_model": user.about_me_model,
        "about_me_updating": updating,
        "pending_persona_notes": pending_notes,
        "pending_persona_count": len(pending_notes),
        "persona_revisions": list_persona_revisions(db, user.id, user.timezone, limit=12),
        "social_links": user.social_links or [],
        "timezone": user.timezone,
    }


@router.get("/profile")
def get_profile(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _profile_payload(db, user)


@router.put("/profile")
def update_profile(
    payload: ProfileUpdateRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    if payload.about_me is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="About Me is automatically synthesized from your memories by Gemma 4 and cannot be edited manually.",
        )

    validated_links: list[dict[str, str]] = []
    for item in payload.social_links:
        try:
            url = validate_http_url(item.url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        validated_links.append({"label": item.label.strip(), "url": url})

    user.name = payload.name.strip()
    user.social_links = validated_links
    user.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(user)
    return _profile_payload(db, user)


@router.get("/profile/persona/status")
def get_persona_status(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    uid = str(user.id)
    updating = persona_bus.is_running(uid) or user.about_me_status == "processing"
    pending_count = len(list_pending_persona_notes(db, user.id, user.timezone, limit=50))
    return {
        "updating": updating,
        "status": "processing" if updating else (user.about_me_status or "idle"),
        "about_me_updated_at": user.about_me_updated_at.isoformat() if user.about_me_updated_at else None,
        "about_me_model": user.about_me_model,
        "about_me_error": user.about_me_error,
        "has_about_me": bool((user.about_me or "").strip()),
        "pending_count": pending_count,
    }


@router.get("/profile/persona/pending")
def get_pending_persona_notes(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    items = list_pending_persona_notes(db, user.id, user.timezone, limit=50)
    return {"items": items, "count": len(items)}


@router.post("/profile/persona/notes/{note_id}/approve", status_code=status.HTTP_202_ACCEPTED)
def approve_note_for_persona(
    note_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    note = db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == user.id, Note.deleted_at.is_(None))
    ).scalar_one_or_none()
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found.")
    note.persona_status = "approved"
    db.commit()
    started = schedule_persona_update_background(user.id, trigger_note_id=note.id)
    return {
        "note_id": str(note.id),
        "persona_status": "approved",
        "started": started,
        "updating": True,
        "message": "Approved — updating your About Me in the background." if started else "Approved — queued behind active About Me update.",
    }


@router.post("/profile/persona/approve-all", status_code=status.HTTP_202_ACCEPTED)
def approve_all_pending_notes_for_persona(
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    pending_notes = list(
        db.execute(
            select(Note)
            .where(
                Note.user_id == user.id,
                Note.deleted_at.is_(None),
                Note.enrichment_status == "completed",
                Note.persona_status == "pending",
            )
            .order_by(Note.created_at.asc())
        ).scalars().all()
    )
    if not pending_notes:
        return {
            "approved_count": 0,
            "note_ids": [],
            "started": False,
            "updating": persona_bus.is_running(str(user.id)),
            "message": "No pending notes waiting for About Me approval.",
        }
    note_ids: list[uuid.UUID] = []
    for n in pending_notes:
        n.persona_status = "approved"
        note_ids.append(n.id)
    db.commit()
    started = schedule_persona_update_background(
        user.id,
        trigger_note_id=note_ids[-1],
        batch_note_ids=note_ids,
    )
    return {
        "approved_count": len(note_ids),
        "note_ids": [str(nid) for nid in note_ids],
        "started": started,
        "updating": True,
        "message": (
            f"Approved all {len(note_ids)} pending notes — merging them into About Me without losing earlier details."
            if started
            else f"Approved all {len(note_ids)} pending notes — queued behind the active About Me update."
        ),
    }


@router.post("/profile/persona/notes/{note_id}/skip")
def skip_note_for_persona(
    note_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    note = db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == user.id, Note.deleted_at.is_(None))
    ).scalar_one_or_none()
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found.")
    note.persona_status = "skipped"
    db.commit()
    return {
        "note_id": str(note.id),
        "persona_status": "skipped",
        "message": "Skipped this note for About Me.",
    }


@router.post("/profile/persona/rebuild", status_code=status.HTTP_202_ACCEPTED)
def rebuild_persona(user: User = Depends(require_csrf)):
    started = schedule_persona_update_background(user.id, rebuild_all=True)
    return {
        "started": started,
        "updating": True,
        "message": "Persona synthesis started in the background." if started else "Persona update already queued.",
    }


@router.get("/profile/persona/stream", response_class=EventSourceResponse)
async def stream_persona_progress(
    request: Request,
    start: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AsyncIterable[ServerSentEvent]:
    uid = str(user.id)
    snapshot_bio = user.about_me
    snapshot_status = user.about_me_status
    snapshot_updated = user.about_me_updated_at.isoformat() if user.about_me_updated_at else None
    snapshot_model = user.about_me_model
    revs = list_persona_revisions(db, user.id, user.timezone, limit=12)
    db.close()

    history, queue = persona_bus.subscribe(uid)
    if start and not persona_bus.is_running(uid):
        schedule_persona_update_background(user.id, rebuild_all=True)

    try:
        sent_terminal = False
        for ev in history:
            yield ServerSentEvent(event="progress", data=ev)
            if ev.get("stage") == "Saving portrait" and ev.get("status") in ("completed", "pending"):
                sent_terminal = True

        if not persona_bus.is_running(uid):
            if not sent_terminal:
                yield ServerSentEvent(
                    event="progress",
                    data={
                        "stage": "Saving portrait",
                        "status": "completed" if snapshot_bio else "waiting",
                        "about_me": snapshot_bio,
                        "about_me_status": snapshot_status or "idle",
                        "about_me_updated_at": snapshot_updated,
                        "about_me_model": snapshot_model,
                        "revisions": revs,
                        "detail": (
                            "About Me loaded from PostgreSQL."
                            if snapshot_bio
                            else "Ready to write your simple first-person About Me from captured notes."
                        ),
                    },
                )
            return

        while True:
            if await request.is_disconnected():
                break
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=15.0)
            except asyncio.TimeoutError:
                yield ServerSentEvent(comment="keepalive")
                continue
            if ev is None:
                break
            yield ServerSentEvent(event="progress", data=ev)
            if ev.get("stage") == "Saving portrait" and ev.get("status") in ("completed", "pending"):
                break
    finally:
        persona_bus.unsubscribe(uid, queue)


@router.get("/stats")
def get_habit_stats(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Gentle cumulative habit stats that never reset or decrease."""
    try:
        tz = ZoneInfo(user.timezone or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")

    notes_dates = db.execute(
        select(Note.created_at).where(Note.user_id == user.id, Note.deleted_at.is_(None))
    ).scalars().all()

    local_now = datetime.now(tz)
    week_start_local = (local_now - timedelta(days=local_now.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )

    distinct_days: set = set()
    this_week = 0
    for dt in notes_dates:
        ldt = dt.astimezone(tz)
        distinct_days.add(ldt.date())
        if ldt >= week_start_local:
            this_week += 1

    return {
        "days_written": len(distinct_days),
        "total_memories": len(notes_dates),
        "this_week": this_week,
    }
