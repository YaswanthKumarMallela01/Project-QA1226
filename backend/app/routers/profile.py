from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, require_csrf
from app.models import Note, User
from app.services.security import validate_http_url

router = APIRouter(prefix="/api", tags=["profile"])


class SocialLinkItem(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    url: str = Field(min_length=4, max_length=500)


class ProfileUpdateRequest(BaseModel):
    name: str = Field(default="", max_length=120)
    about_me: str = Field(default="", max_length=2000)
    social_links: list[SocialLinkItem] = Field(default_factory=list, max_length=15)


@router.get("/profile")
def get_profile(user: User = Depends(get_current_user)):
    return {
        "email": user.email,
        "name": user.name,
        "about_me": user.about_me,
        "social_links": user.social_links or [],
        "timezone": user.timezone,
    }


@router.put("/profile")
def update_profile(
    payload: ProfileUpdateRequest,
    user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    validated_links: list[dict[str, str]] = []
    for item in payload.social_links:
        try:
            url = validate_http_url(item.url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        validated_links.append({"label": item.label.strip(), "url": url})

    user.name = payload.name.strip()
    user.about_me = payload.about_me.strip()
    user.social_links = validated_links
    user.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(user)
    return {
        "email": user.email,
        "name": user.name,
        "about_me": user.about_me,
        "social_links": user.social_links or [],
        "timezone": user.timezone,
    }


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
