from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db, get_session_factory
from app.deps import get_current_user, require_csrf
from app.models import User
from app.services.decisions import (
    complete_decision_session,
    decision_session_to_dict,
    delete_decision_session,
    get_decision_session,
    list_decision_sessions,
    start_decision_session,
)

router = APIRouter(prefix="/api/decisions", tags=["decisions"])


class StartDecisionRequest(BaseModel):
    situation: str = Field(min_length=3, max_length=2000)


class DecisionAnswerItem(BaseModel):
    question_id: str = Field(min_length=1, max_length=32)
    answer: str = Field(default="", max_length=2000)


class CompleteDecisionRequest(BaseModel):
    answers: list[DecisionAnswerItem] = Field(default_factory=list)
    skip_clarifications: bool = False


def _stream_worker(work_fn) -> StreamingResponse:
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def push_event(ev: dict[str, Any]) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, ev)
        except RuntimeError:
            pass

    def runner() -> None:
        try:
            work_fn(push_event)
        except LookupError as exc:
            push_event(
                {
                    "stage": "Ready",
                    "status": "failed",
                    "detail": str(exc)[:180],
                    "trace_line": f"[error] {str(exc)[:180]}",
                    "error": str(exc)[:180],
                }
            )
        except Exception as exc:
            push_event(
                {
                    "stage": "Ready",
                    "status": "failed",
                    "detail": f"Decision Maker failed: {str(exc)[:180]}",
                    "trace_line": f"[error] {str(exc)[:180]}",
                    "error": str(exc)[:180],
                }
            )
        finally:
            try:
                loop.call_soon_threadsafe(queue.put_nowait, None)
            except RuntimeError:
                pass

    loop.run_in_executor(None, runner)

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


@router.get("")
def get_decisions(
    limit: int = Query(default=50, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {"items": list_decision_sessions(db, user, limit=limit)}


@router.get("/{session_id}")
def get_single_decision(
    session_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    row = get_decision_session(db, user, session_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Decision session not found.")
    return {"session": decision_session_to_dict(row, user.timezone)}


@router.delete("/{session_id}")
def remove_decision(
    session_id: uuid.UUID,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    deleted = delete_decision_session(db, user, session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Decision session not found.")
    return {"deleted": True}


@router.post("/start")
def start_decision(
    payload: StartDecisionRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    return {"session": start_decision_session(db, user, payload.situation)}


@router.post("/start/stream")
async def start_decision_stream(
    payload: StartDecisionRequest,
    user: User = Depends(require_csrf),
):
    user_id = user.id

    def work(push_event):
        factory = get_session_factory()
        worker_db = factory()
        try:
            worker_user = worker_db.execute(select(User).where(User.id == user_id)).scalar_one()
            start_decision_session(
                worker_db,
                worker_user,
                payload.situation,
                on_progress=push_event,
            )
        finally:
            worker_db.close()

    return _stream_worker(work)


@router.post("/{session_id}/complete")
def complete_decision(
    session_id: uuid.UUID,
    payload: CompleteDecisionRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    try:
        ans_dicts = [a.model_dump() for a in payload.answers]
        session = complete_decision_session(
            db,
            user,
            session_id,
            ans_dicts,
            skip_clarifications=payload.skip_clarifications,
        )
        return {"session": session}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{session_id}/complete/stream")
async def complete_decision_stream(
    session_id: uuid.UUID,
    payload: CompleteDecisionRequest,
    user: User = Depends(require_csrf),
):
    user_id = user.id
    ans_dicts = [a.model_dump() for a in payload.answers]
    skip = payload.skip_clarifications

    def work(push_event):
        factory = get_session_factory()
        worker_db = factory()
        try:
            worker_user = worker_db.execute(select(User).where(User.id == user_id)).scalar_one()
            complete_decision_session(
                worker_db,
                worker_user,
                session_id,
                ans_dicts,
                skip_clarifications=skip,
                on_progress=push_event,
            )
        finally:
            worker_db.close()

    return _stream_worker(work)
