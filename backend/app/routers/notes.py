from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterable

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response, status
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db, get_session_factory
from app.deps import get_current_user, require_csrf
from app.models import Note, User
from app.services.enrichment import note_to_dict, progress_bus, run_enrichment_background
from app.services.gemini_client import get_gemini_provider
from app.services.notes import (
    NoteServiceError,
    create_note_raw,
    edit_note_details,
    edit_note_text,
    export_user_data_zip,
    get_user_note,
    get_user_note_facets,
    list_note_revisions,
    permanent_delete_note,
    restore_note_revision,
    restore_trashed_note,
    soft_delete_note,
)

router = APIRouter(prefix="/api/notes", tags=["notes"])


class ManualDetailsInput(BaseModel):
    title: str | None = None
    summary: str | None = None
    note_type: str | None = None
    author_or_speaker: str | None = None
    source_title: str | None = None
    source_type: str | None = None
    source_url: str | None = None
    topics: list[str] | None = None
    importance: int | None = Field(default=None, ge=1, le=5)


class CreateNoteRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=10000)
    manual_details: ManualDetailsInput | None = None
    defer_enrichment: bool = False


class EditNoteTextRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=10000)
    expected_version: int = Field(ge=1)


class EditNoteDetailsRequest(BaseModel):
    expected_version: int = Field(ge=1)
    title: str | None = None
    summary: str | None = None
    note_type: str | None = None
    author_or_speaker: str | None = None
    source_title: str | None = None
    source_type: str | None = None
    source_url: str | None = None
    topics: list[str] | None = None
    tags: list[str] | None = None
    importance: int | None = None
    importance_reason: str | None = None
    is_pinned: bool | None = None


class RestoreRevisionRequest(BaseModel):
    expected_version: int = Field(ge=1)


class PermanentDeleteRequest(BaseModel):
    confirm: bool = False


@router.get("/facets")
def get_note_facets(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_user_note_facets(db, user.id)


@router.get("/ai-status")
def get_user_ai_queue_status(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    cfg = get_settings()
    ai_ok, ai_status = get_gemini_provider(cfg).check_health()
    pending_count = int(
        db.execute(
            select(func.count())
            .select_from(Note)
            .where(Note.user_id == user.id, Note.deleted_at.is_(None), Note.enrichment_status == "pending")
        ).scalar_one()
    )
    failed_count = int(
        db.execute(
            select(func.count())
            .select_from(Note)
            .where(Note.user_id == user.id, Note.deleted_at.is_(None), Note.enrichment_status == "failed")
        ).scalar_one()
    )
    return {
        "pending_count": pending_count,
        "failed_count": failed_count,
        "total_queued": pending_count + failed_count,
        "ai_reachable": ai_ok,
        "ai_status": ai_status,
    }


@router.post("/retry-pending")
def retry_all_pending_notes(
    background_tasks: BackgroundTasks,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    queued_notes = list(
        db.execute(
            select(Note)
            .where(
                Note.user_id == user.id,
                Note.deleted_at.is_(None),
                Note.enrichment_status.in_(("pending", "failed")),
            )
            .order_by(Note.created_at.desc())
            .limit(25)
        ).scalars().all()
    )
    note_ids: list[str] = []
    for n in queued_notes:
        n.enrichment_status = "pending"
        n.next_retry_at = None
        note_ids.append(str(n.id))
    db.commit()
    for n in queued_notes:
        background_tasks.add_task(run_enrichment_background, n.id, False)
    return {"queued": len(note_ids), "note_ids": note_ids}


@router.post("", status_code=status.HTTP_201_CREATED)
def capture_note(
    payload: CreateNoteRequest,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        manual_dict = payload.manual_details.model_dump(exclude_none=True) if payload.manual_details else None
        note = create_note_raw(db, user, payload.raw_text, manual_details=manual_dict)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})

    if not payload.defer_enrichment:
        cfg = get_settings()
        progress_bus.publish(
            str(note.id),
            {
                "stage": "Saving",
                "status": "completed",
                "note_id": str(note.id),
                "provider": cfg.active_ai_provider,
                "model": cfg.active_chat_model,
                "detail": f"Raw note committed with SHA-256 checksum ({len(note.raw_text):,} chars).",
                "trace_line": f"[postgres] COMMIT notes + note_revisions (id={str(note.id)[:8]}, sha256={note.raw_checksum[:12]}..., ver={note.version})",
            },
        )
        background_tasks.add_task(run_enrichment_background, note.id, False)
    return {"note": note_to_dict(note, user.timezone)}


@router.get("/{note_id}/stream", response_class=EventSourceResponse)
async def stream_note_progress(
    note_id: uuid.UUID,
    request: Request,
    start: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AsyncIterable[ServerSentEvent]:
    uid = user.id
    tz_name = user.timezone or "UTC"
    try:
        note = get_user_note(db, uid, note_id, include_deleted=False)
        nid = str(note.id)
        note_status = note.enrichment_status
        note_snapshot = note_to_dict(note, tz_name)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    finally:
        # Release DB connection immediately before holding SSE stream open
        db.close()

    history, queue = progress_bus.subscribe(nid)

    # Trigger live enrichment right as the SSE subscriber attaches
    if start and note_status in ("pending", "failed") and not progress_bus.is_running(nid):
        asyncio.get_running_loop().run_in_executor(None, run_enrichment_background, note_id, False)

    try:
        sent_stored = False
        for ev in history:
            # ServerSentEvent.data automatically JSON-serializes dicts cleanly!
            yield ServerSentEvent(event="progress", data=ev)
            if ev.get("stage") == "Stored":
                sent_stored = True

        if not sent_stored and note_status == "completed" and not progress_bus.is_running(nid):
            yield ServerSentEvent(
                event="progress",
                data={
                    "stage": "Stored",
                    "status": "completed",
                    "enrichment_status": "completed",
                    "note_id": nid,
                    "detail": "All embeddings, extracted details, and graph links stored.",
                    "note": note_snapshot,
                },
            )
            return

        if sent_stored:
            return

        idle_ticks = 0
        while True:
            if await request.is_disconnected():
                break
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=2.0)
                idle_ticks = 0
            except asyncio.TimeoutError:
                idle_ticks += 1
                # DB-backed reconciliation: handles multi-worker / restarted stream handoffs cleanly
                with get_session_factory()() as check_db:
                    fresh = check_db.execute(
                        select(Note).where(Note.id == note_id, Note.user_id == uid, Note.deleted_at.is_(None))
                    ).scalar_one_or_none()
                    if fresh is None:
                        break
                    if fresh.enrichment_status == "completed":
                        yield ServerSentEvent(
                            event="progress",
                            data={
                                "stage": "Stored",
                                "status": "completed",
                                "enrichment_status": "completed",
                                "note_id": nid,
                                "detail": "All embeddings, extracted details, and graph links stored.",
                                "note": note_to_dict(fresh, tz_name),
                            },
                        )
                        break
                    if (
                        fresh.enrichment_status == "failed"
                        or (fresh.enrichment_status == "pending" and fresh.enrichment_error)
                    ) and not progress_bus.is_running(nid):
                        yield ServerSentEvent(
                            event="progress",
                            data={
                                "stage": "Stored",
                                "status": fresh.enrichment_status,
                                "enrichment_status": fresh.enrichment_status,
                                "note_id": nid,
                                "detail": fresh.enrichment_error or "Enrichment queued for automatic retry.",
                                "note": note_to_dict(fresh, tz_name),
                            },
                        )
                        break
                if idle_ticks >= 7:
                    idle_ticks = 0
                    yield ServerSentEvent(comment="keepalive")
                continue
            if ev is None:
                break
            yield ServerSentEvent(event="progress", data=ev)
            if ev.get("stage") == "Stored":
                break
    finally:
        progress_bus.unsubscribe(nid, queue)


@router.post("/{note_id}/retry-enrichment")
def retry_enrichment_now(
    note_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        note = get_user_note(db, user.id, note_id, include_deleted=False)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)

    note.enrichment_status = "pending"
    note.next_retry_at = None
    db.commit()
    background_tasks.add_task(run_enrichment_background, note.id, False)
    return {"note": note_to_dict(note, user.timezone)}


@router.get("")
def list_notes(
    q: str | None = Query(default=None),
    author: str | None = Query(default=None),
    enrichment_status: str | None = Query(default=None),
    trash: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    stmt = select(Note).where(Note.user_id == user.id)
    if trash:
        stmt = stmt.where(Note.deleted_at.is_not(None))
    else:
        stmt = stmt.where(Note.deleted_at.is_(None))

    if enrichment_status and enrichment_status.strip():
        es_norm = enrichment_status.strip().lower()
        if es_norm in ("pending_queue", "queued"):
            stmt = stmt.where(Note.enrichment_status.in_(("pending", "failed")))
        elif es_norm in ("pending", "failed", "completed"):
            stmt = stmt.where(Note.enrichment_status == es_norm)

    if author and author.strip():
        stmt = stmt.where(func.lower(func.coalesce(Note.author_or_speaker, "")) == author.strip().lower())

    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Note.raw_text.ilike(like_pat),
                func.coalesce(Note.title, "").ilike(like_pat),
                func.coalesce(Note.author_or_speaker, "").ilike(like_pat),
                func.coalesce(Note.source_title, "").ilike(like_pat),
            )
        )

    pending_count = int(
        db.execute(
            select(func.count())
            .select_from(Note)
            .where(
                Note.user_id == user.id,
                Note.deleted_at.is_(None),
                Note.enrichment_status.in_(("pending", "failed")),
            )
        ).scalar_one()
    )
    total = int(
        db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    )
    rows = db.execute(
        stmt.order_by(Note.created_at.desc()).offset(offset).limit(limit)
    ).scalars().all()
    return {
        "total": total,
        "pending_count": pending_count,
        "notes": [note_to_dict(n, user.timezone) for n in rows],
    }


@router.get("/export")
def export_my_data(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    zip_bytes = export_user_data_zip(db, user)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="project-qa1226-export.zip"'},
    )


@router.get("/{note_id}")
def get_note(
    note_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        note = get_user_note(db, user.id, note_id, include_deleted=True)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    return {"note": note_to_dict(note, user.timezone)}


@router.put("/{note_id}/text")
def update_note_text(
    note_id: uuid.UUID,
    payload: EditNoteTextRequest,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        note = edit_note_text(
            db,
            user,
            note_id,
            raw_text=payload.raw_text,
            expected_version=payload.expected_version,
        )
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})

    background_tasks.add_task(run_enrichment_background, note.id, False)
    return {"note": note_to_dict(note, user.timezone)}


@router.patch("/{note_id}/details")
def update_note_details(
    note_id: uuid.UUID,
    payload: EditNoteDetailsRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    updates = payload.model_dump(exclude={"expected_version"}, exclude_unset=True)
    try:
        note = edit_note_details(
            db,
            user,
            note_id,
            expected_version=payload.expected_version,
            updates=updates,
        )
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {"note": note_to_dict(note, user.timezone)}


@router.get("/{note_id}/revisions")
def get_revisions(
    note_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        revs = list_note_revisions(db, user.id, note_id)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)

    return {
        "revisions": [
            {
                "id": str(r.id),
                "version": r.version,
                "raw_text": r.raw_text,
                "raw_checksum": r.raw_checksum,
                "metadata_snapshot": r.metadata_snapshot,
                "change_reason": r.change_reason,
                "created_at": r.created_at.isoformat(),
            }
            for r in revs
        ]
    }


@router.post("/{note_id}/revisions/{revision_id}/restore")
def restore_revision_endpoint(
    note_id: uuid.UUID,
    revision_id: uuid.UUID,
    payload: RestoreRevisionRequest,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        note = restore_note_revision(
            db,
            user,
            note_id,
            revision_id,
            expected_version=payload.expected_version,
        )
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})

    if note.enrichment_status == "pending":
        background_tasks.add_task(run_enrichment_background, note.id, True)
    return {"note": note_to_dict(note, user.timezone)}


@router.delete("/{note_id}")
def move_to_trash(
    note_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        note = soft_delete_note(db, user, note_id)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    return {"note": note_to_dict(note, user.timezone)}


@router.post("/{note_id}/restore")
def restore_from_trash(
    note_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        note = restore_trashed_note(db, user, note_id)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    return {"note": note_to_dict(note, user.timezone)}


@router.delete("/{note_id}/permanent")
def delete_permanently(
    note_id: uuid.UUID,
    payload: PermanentDeleteRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        permanent_delete_note(db, user, note_id, confirm=payload.confirm)
    except NoteServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {"deleted": True}
