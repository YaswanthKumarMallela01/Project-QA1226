from __future__ import annotations

import io
import json
import re
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.models import Note, NoteChunk, NoteRevision, RecallHistory, User
from app.services.backup import newest_verified_backup
from app.services.chunking import chunk_note_text
from app.services.enrichment import cleanup_orphan_entities, note_to_dict, sync_note_entities
from app.services.security import sha256_text, validate_http_url


class NoteServiceError(Exception):
    def __init__(self, message: str, status_code: int = 400, code: str = "NOTE_ERROR"):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


def _snapshot_metadata(note: Note) -> dict[str, Any]:
    return {
        "title": note.title,
        "summary": note.summary,
        "note_type": note.note_type,
        "author_or_speaker": note.author_or_speaker,
        "source_title": note.source_title,
        "source_type": note.source_type,
        "source_url": note.source_url,
        "topics": list(note.topics or []),
        "tags": list(note.tags or []),
        "importance": note.importance,
        "importance_reason": note.importance_reason,
        "is_pinned": note.is_pinned,
        "manual_overrides": list(note.manual_overrides or []),
    }


def _record_revision(db: Session, note: Note, reason: str, now: datetime | None = None) -> NoteRevision:
    rev = NoteRevision(
        note_id=note.id,
        user_id=note.user_id,
        version=note.version,
        raw_text=note.raw_text,
        raw_checksum=note.raw_checksum,
        metadata_snapshot=_snapshot_metadata(note),
        change_reason=reason,
        created_at=now or datetime.now(timezone.utc),
    )
    db.add(rev)
    db.flush()
    return rev


def create_note_raw(
    db: Session,
    user: User,
    raw_text: str,
    *,
    manual_details: dict[str, Any] | None = None,
    settings: Settings | None = None,
    created_at: datetime | None = None,
) -> Note:
    """Save-first persistence: commits raw text, checksum, optional manual metadata, chunks, and initial revision BEFORE any AI call."""
    cfg = settings or get_settings()
    if not raw_text or not raw_text.strip():
        raise NoteServiceError("Note text cannot be empty.", 422, "EMPTY_NOTE")
    if len(raw_text) > cfg.max_note_chars:
        raise NoteServiceError(
            f"Note exceeds maximum length of {cfg.max_note_chars} characters.",
            422,
            "NOTE_TOO_LONG",
        )

    ts = created_at or datetime.now(timezone.utc)
    checksum = sha256_text(raw_text)

    note = Note(
        user_id=user.id,
        raw_text=raw_text,
        raw_checksum=checksum,
        version=1,
        enrichment_status="pending",
        topics=[],
        tags=[],
        manual_overrides=[],
        created_at=ts,
    )

    if manual_details:
        overrides: list[str] = []
        for field in ("title", "summary", "author_or_speaker", "source_title", "source_type"):
            val = manual_details.get(field)
            if isinstance(val, str) and val.strip():
                setattr(note, field, val.strip())
                overrides.append(field)
        src_url_val = manual_details.get("source_url")
        if isinstance(src_url_val, str) and src_url_val.strip():
            try:
                note.source_url = validate_http_url(src_url_val.strip())
            except ValueError as exc:
                raise NoteServiceError(str(exc), 422, "INVALID_SOURCE_URL") from exc
            overrides.append("source_url")
        nt = manual_details.get("note_type")
        if nt in ("thought", "quote", "podcast-note", "video-note", "idea", "other"):
            note.note_type = nt
            overrides.append("note_type")
        topics_val = manual_details.get("topics")
        if isinstance(topics_val, list):
            cleaned_topics = [str(t).strip()[:80] for t in topics_val if str(t).strip()][:5]
            if cleaned_topics:
                note.topics = cleaned_topics
                overrides.append("topics")
        imp_val = manual_details.get("importance")
        if imp_val is not None:
            iv = int(imp_val)
            if 1 <= iv <= 5:
                note.importance = iv
                overrides.append("importance")
        note.manual_overrides = sorted(set(overrides))

    db.add(note)
    db.flush()

    for idx, piece in enumerate(chunk_note_text(raw_text)):
        db.add(
            NoteChunk(
                note_id=note.id,
                user_id=user.id,
                chunk_index=idx,
                chunk_text=piece,
                created_at=ts,
            )
        )

    if note.manual_overrides:
        sync_note_entities(db, note)

    _record_revision(db, note, reason="initial", now=ts)
    db.commit()
    db.refresh(note)
    return note


def get_user_note_facets(db: Session, user_id: uuid.UUID) -> dict[str, list[str]]:
    """Return sorted distinct registered metadata values for autocomplete dropdowns."""
    rows = db.execute(
        select(
            Note.title,
            Note.author_or_speaker,
            Note.source_title,
            Note.source_type,
            Note.topics,
        ).where(Note.user_id == user_id, Note.deleted_at.is_(None))
    ).fetchall()

    titles: dict[str, str] = {}
    authors: dict[str, str] = {}
    sources: dict[str, str] = {}
    source_types: dict[str, str] = {}
    topics: dict[str, str] = {}

    for title, author, source, stype, tlist in rows:
        if title and title.strip():
            titles.setdefault(title.strip().lower(), title.strip())
        if author and author.strip():
            authors.setdefault(author.strip().lower(), author.strip())
        if source and source.strip():
            sources.setdefault(source.strip().lower(), source.strip())
        if stype and stype.strip():
            source_types.setdefault(stype.strip().lower(), stype.strip())
        for t in tlist or []:
            if t and t.strip():
                topics.setdefault(t.strip().lower(), t.strip())

    return {
        "titles": sorted(titles.values(), key=str.lower),
        "authors": sorted(authors.values(), key=str.lower),
        "sources": sorted(sources.values(), key=str.lower),
        "source_types": sorted(source_types.values(), key=str.lower),
        "topics": sorted(topics.values(), key=str.lower),
    }


def get_user_note(db: Session, user_id: uuid.UUID, note_id: uuid.UUID, *, include_deleted: bool = False) -> Note:
    stmt = select(Note).where(Note.id == note_id, Note.user_id == user_id)
    if not include_deleted:
        stmt = stmt.where(Note.deleted_at.is_(None))
    note = db.execute(stmt).scalar_one_or_none()
    if note is None:
        raise NoteServiceError("Note not found.", 404, "NOT_FOUND")
    return note


def edit_note_text(
    db: Session,
    user: User,
    note_id: uuid.UUID,
    *,
    raw_text: str,
    expected_version: int,
    settings: Settings | None = None,
) -> Note:
    cfg = settings or get_settings()
    if not raw_text or not raw_text.strip():
        raise NoteServiceError("Note text cannot be empty.", 422, "EMPTY_NOTE")
    if len(raw_text) > cfg.max_note_chars:
        raise NoteServiceError(
            f"Note exceeds maximum length of {cfg.max_note_chars} characters.",
            422,
            "NOTE_TOO_LONG",
        )

    note = get_user_note(db, user.id, note_id, include_deleted=False)
    if note.version != expected_version:
        raise NoteServiceError(
            f"Version conflict: expected version {expected_version}, but note is at version {note.version}. Please refresh.",
            409,
            "VERSION_CONFLICT",
        )

    now = datetime.now(timezone.utc)
    note.raw_text = raw_text
    note.raw_checksum = sha256_text(raw_text)
    note.version += 1
    note.updated_at = now  # created_at NEVER changes!
    note.enrichment_status = "pending"
    note.enrichment_error = None
    note.next_retry_at = None

    db.execute(delete(NoteChunk).where(NoteChunk.note_id == note.id))
    for idx, piece in enumerate(chunk_note_text(raw_text)):
        db.add(
            NoteChunk(
                note_id=note.id,
                user_id=user.id,
                chunk_index=idx,
                chunk_text=piece,
                created_at=now,
            )
        )

    _record_revision(db, note, reason="edit_text", now=now)
    db.commit()
    db.refresh(note)
    return note


EDITABLE_DETAIL_FIELDS = {
    "title",
    "summary",
    "note_type",
    "author_or_speaker",
    "source_title",
    "source_type",
    "source_url",
    "topics",
    "tags",
    "importance",
    "importance_reason",
    "is_pinned",
}


def edit_note_details(
    db: Session,
    user: User,
    note_id: uuid.UUID,
    *,
    expected_version: int,
    updates: dict[str, Any],
) -> Note:
    note = get_user_note(db, user.id, note_id, include_deleted=False)
    if note.version != expected_version:
        raise NoteServiceError(
            f"Version conflict: expected version {expected_version}, but note is at version {note.version}. Please refresh.",
            409,
            "VERSION_CONFLICT",
        )

    overrides = set(note.manual_overrides or [])
    changed = False
    for key, val in updates.items():
        if key not in EDITABLE_DETAIL_FIELDS:
            continue
        if key in ("title", "summary", "author_or_speaker", "source_title", "source_type", "importance_reason"):
            cleaned = val.strip() if isinstance(val, str) and val.strip() else None
            setattr(note, key, cleaned)
            overrides.add(key)
            changed = True
        elif key == "source_url":
            if isinstance(val, str) and val.strip():
                try:
                    note.source_url = validate_http_url(val.strip())
                except ValueError as exc:
                    raise NoteServiceError(str(exc), 422, "INVALID_SOURCE_URL") from exc
            else:
                note.source_url = None
            overrides.add(key)
            changed = True
        elif key == "note_type":
            if val not in ("thought", "quote", "podcast-note", "video-note", "idea", "other"):
                raise NoteServiceError("Invalid note_type.", 422, "INVALID_NOTE_TYPE")
            note.note_type = val
            overrides.add(key)
            changed = True
        elif key == "topics":
            cleaned_list = [str(x).strip()[:80] for x in (val or []) if str(x).strip()][:5]
            note.topics = cleaned_list
            overrides.add(key)
            changed = True
        elif key == "tags":
            cleaned_tags = [str(x).strip().lower().lstrip("#")[:50] for x in (val or []) if str(x).strip()][:6]
            note.tags = cleaned_tags
            overrides.add(key)
            changed = True
        elif key == "importance":
            if val is not None:
                iv = int(val)
                if not (1 <= iv <= 5):
                    raise NoteServiceError("Importance must be between 1 and 5.", 422, "INVALID_IMPORTANCE")
                note.importance = iv
            else:
                note.importance = None
            overrides.add(key)
            changed = True
        elif key == "is_pinned":
            note.is_pinned = bool(val)
            changed = True

    if not changed:
        return note

    now = datetime.now(timezone.utc)
    note.manual_overrides = sorted(overrides)
    note.version += 1
    note.updated_at = now
    sync_note_entities(db, note)
    _record_revision(db, note, reason="edit_details", now=now)
    db.commit()
    db.refresh(note)
    return note


def list_note_revisions(db: Session, user_id: uuid.UUID, note_id: uuid.UUID) -> list[NoteRevision]:
    get_user_note(db, user_id, note_id, include_deleted=True)
    return list(
        db.execute(
            select(NoteRevision)
            .where(NoteRevision.note_id == note_id, NoteRevision.user_id == user_id)
            .order_by(NoteRevision.version.desc(), NoteRevision.created_at.desc())
        ).scalars().all()
    )


def restore_note_revision(
    db: Session,
    user: User,
    note_id: uuid.UUID,
    revision_id: uuid.UUID,
    *,
    expected_version: int,
) -> Note:
    note = get_user_note(db, user.id, note_id, include_deleted=False)
    if note.version != expected_version:
        raise NoteServiceError(
            f"Version conflict: expected version {expected_version}, but note is at version {note.version}.",
            409,
            "VERSION_CONFLICT",
        )
    rev = db.execute(
        select(NoteRevision).where(
            NoteRevision.id == revision_id,
            NoteRevision.note_id == note_id,
            NoteRevision.user_id == user.id,
        )
    ).scalar_one_or_none()
    if rev is None:
        raise NoteServiceError("Revision not found.", 404, "REVISION_NOT_FOUND")

    now = datetime.now(timezone.utc)
    text_changed = note.raw_text != rev.raw_text
    note.raw_text = rev.raw_text
    note.raw_checksum = sha256_text(rev.raw_text)

    snap = rev.metadata_snapshot or {}
    note.title = snap.get("title")
    note.summary = snap.get("summary")
    note.note_type = snap.get("note_type")
    note.author_or_speaker = snap.get("author_or_speaker")
    note.source_title = snap.get("source_title")
    note.source_type = snap.get("source_type")
    note.topics = list(snap.get("topics") or [])
    note.tags = list(snap.get("tags") or [])
    note.importance = snap.get("importance")
    note.importance_reason = snap.get("importance_reason")
    note.is_pinned = bool(snap.get("is_pinned", False))
    note.manual_overrides = list(snap.get("manual_overrides") or [])

    note.version += 1
    note.updated_at = now

    if text_changed:
        note.enrichment_status = "pending"
        db.execute(delete(NoteChunk).where(NoteChunk.note_id == note.id))
        for idx, piece in enumerate(chunk_note_text(note.raw_text)):
            db.add(
                NoteChunk(
                    note_id=note.id,
                    user_id=user.id,
                    chunk_index=idx,
                    chunk_text=piece,
                    created_at=now,
                )
            )

    sync_note_entities(db, note)
    _record_revision(db, note, reason="restore_revision", now=now)
    db.commit()
    db.refresh(note)
    return note


def soft_delete_note(db: Session, user: User, note_id: uuid.UUID) -> Note:
    note = get_user_note(db, user.id, note_id, include_deleted=False)
    note.deleted_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(note)
    return note


def restore_trashed_note(db: Session, user: User, note_id: uuid.UUID) -> Note:
    note = get_user_note(db, user.id, note_id, include_deleted=True)
    if note.deleted_at is None:
        return note
    note.deleted_at = None
    sync_note_entities(db, note)
    db.commit()
    db.refresh(note)
    return note


def permanent_delete_note(db: Session, user: User, note_id: uuid.UUID, *, confirm: bool) -> None:
    if not confirm:
        raise NoteServiceError("Permanent deletion requires explicit confirmation.", 400, "CONFIRM_REQUIRED")
    note = get_user_note(db, user.id, note_id, include_deleted=True)
    if note.deleted_at is None:
        raise NoteServiceError(
            "Notes must be moved to Trash before permanent deletion.",
            400,
            "NOT_IN_TRASH",
        )
    db.delete(note)
    db.flush()
    cleanup_orphan_entities(db, user.id)
    db.commit()


def purge_expired_trash(
    db: Session,
    *,
    settings: Settings | None = None,
    now: datetime | None = None,
    max_backup_age_hours: int = 48,
) -> dict[str, Any]:
    """Purge trashed notes older than 30 days ONLY after confirming a recent verified backup exists."""
    cfg = settings or get_settings()
    ts = now or datetime.now(timezone.utc)
    newest = newest_verified_backup(cfg)
    if newest is None or (ts - newest[2]) > timedelta(hours=max_backup_age_hours):
        return {
            "purged": 0,
            "skipped_reason": "No recent verified backup within 48 hours; refusing to purge Trash.",
        }

    cutoff = ts - timedelta(days=30)
    expired_notes = list(
        db.execute(select(Note).where(Note.deleted_at.is_not(None), Note.deleted_at < cutoff)).scalars().all()
    )
    affected_users: set[uuid.UUID] = set()
    for n in expired_notes:
        affected_users.add(n.user_id)
        db.delete(n)
    db.flush()
    for uid in affected_users:
        cleanup_orphan_entities(db, uid)
    db.commit()
    return {"purged": len(expired_notes), "skipped_reason": None}


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", value.strip().lower()).strip("-")
    return slug[:40] or "note"


def export_user_data_zip(db: Session, user: User) -> bytes:
    """Full-fidelity JSON + Markdown export of all user notes, trash, and revisions."""
    notes = list(
        db.execute(
            select(Note)
            .where(Note.user_id == user.id)
            .order_by(Note.created_at.desc())
        ).scalars().all()
    )
    revs = list(
        db.execute(
            select(NoteRevision)
            .where(NoteRevision.user_id == user.id)
            .order_by(NoteRevision.created_at.asc())
        ).scalars().all()
    )
    recall_rows = list(
        db.execute(
            select(RecallHistory)
            .where(RecallHistory.user_id == user.id)
            .order_by(RecallHistory.created_at.desc())
        ).scalars().all()
    )
    revs_by_note: dict[str, list[dict[str, Any]]] = {}
    for r in revs:
        nid = str(r.note_id)
        revs_by_note.setdefault(nid, []).append(
            {
                "id": str(r.id),
                "version": r.version,
                "raw_text": r.raw_text,
                "raw_checksum": r.raw_checksum,
                "metadata_snapshot": r.metadata_snapshot,
                "change_reason": r.change_reason,
                "created_at": r.created_at.isoformat(),
            }
        )

    export_payload = {
        "exported_at_utc": datetime.now(timezone.utc).isoformat(),
        "user": {
            "id": str(user.id),
            "email": user.email,
            "name": user.name,
            "about_me": user.about_me,
            "social_links": user.social_links,
            "timezone": user.timezone,
        },
        "notes": [
            {
                **note_to_dict(n, user.timezone),
                "revisions": revs_by_note.get(str(n.id), []),
            }
            for n in notes
        ],
        "recall_history": [
            {
                "id": str(rh.id),
                "query": rh.query,
                "scope_mode": rh.scope_mode,
                "scope_label": rh.scope_label,
                "allow_general": rh.allow_general,
                "response_payload": rh.response_payload,
                "created_at": rh.created_at.isoformat(),
            }
            for rh in recall_rows
        ],
    }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("export.json", json.dumps(export_payload, indent=2, ensure_ascii=False))
        for n in notes:
            folder = "trash" if n.deleted_at is not None else "notes"
            title_or_id = n.title or str(n.id)[:8]
            fname = f"{folder}/{_slugify(title_or_id)}_{str(n.id)[:8]}.md"
            md_lines = [
                "---",
                f"id: {n.id}",
                f"title: {json.dumps(n.title)}",
                f"note_type: {n.note_type or 'thought'}",
                f"author_or_speaker: {json.dumps(n.author_or_speaker)}",
                f"source_title: {json.dumps(n.source_title)}",
                f"source_type: {json.dumps(n.source_type)}",
                f"topics: {json.dumps(n.topics or [])}",
                f"tags: {json.dumps(n.tags or [])}",
                f"importance: {n.importance}",
                f"is_pinned: {n.is_pinned}",
                f"version: {n.version}",
                f"created_at: {n.created_at.isoformat()}",
                f"updated_at: {n.updated_at.isoformat() if n.updated_at else 'null'}",
                f"deleted_at: {n.deleted_at.isoformat() if n.deleted_at else 'null'}",
                f"raw_checksum: {n.raw_checksum}",
                "---",
                "",
                n.raw_text,
                "",
            ]
            if n.summary:
                md_lines.extend(["## Summary", "", n.summary, ""])
            zf.writestr(fname, "\n".join(md_lines))

            for r in revs_by_note.get(str(n.id), []):
                rname = f"revisions/{str(n.id)[:8]}_v{r['version']}_{r['id'][:8]}.md"
                zf.writestr(
                    rname,
                    f"# Revision v{r['version']} ({r['change_reason']}) at {r['created_at']}\n\n{r['raw_text']}\n",
                )

    return buf.getvalue()
