from __future__ import annotations

import logging
import re
import time as pytime
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from pgvector.sqlalchemy import Vector
from sqlalchemy import cast, delete, func, select, text
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.models import Entity, Note, NoteChunk, NoteEntity, RecallHistory, User
from app.services.enrichment import check_and_consume_ai_call
from app.services.gemini_client import (
    GeminiProvider,
    GeminiUnavailableError,
    RecallAnswerSchema,
    extract_first_url,
    get_gemini_provider,
    is_http_url,
)
from app.services.recall_analytics import (
    _STOPWORDS as _QUERY_STOPWORDS,
    classify_recall_intent,
    extract_literal_term_query,
    gather_uncapped_analytics_notes,
    rerank_candidates,
    verify_and_aggregate_analytics,
)

logger = logging.getLogger("qa1226.retrieval")

MONTHS = {
    "january": 1,
    "jan": 1,
    "february": 2,
    "feb": 2,
    "march": 3,
    "mar": 3,
    "april": 4,
    "apr": 4,
    "may": 5,
    "june": 6,
    "jun": 6,
    "july": 7,
    "jul": 7,
    "august": 8,
    "aug": 8,
    "september": 9,
    "sep": 9,
    "sept": 9,
    "october": 10,
    "oct": 10,
    "november": 11,
    "nov": 11,
    "december": 12,
    "dec": 12,
}

WEEKDAYS = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}


@dataclass
class TimeWindow:
    start_utc: datetime
    end_utc: datetime
    description: str


def _local_day_bounds(local_date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start_local = datetime.combine(local_date, time.min, tzinfo=tz)
    end_local = datetime.combine(local_date + timedelta(days=1), time.min, tzinfo=tz) - timedelta(microseconds=1)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def parse_time_filter(
    query: str,
    tz_name: str = "UTC",
    *,
    now_utc: datetime | None = None,
) -> TimeWindow | None:
    """Parse natural-language time references in the user's local timezone and convert to UTC bounds."""
    q = query.lower()
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")

    now_local = (now_utc or datetime.now(timezone.utc)).astimezone(tz)
    today = now_local.date()

    if re.search(r"\btoday\b|\bthis morning\b|\btonight\b", q):
        s, e = _local_day_bounds(today, tz)
        return TimeWindow(s, e, "today")

    if re.search(r"\byesterday\b", q):
        s, e = _local_day_bounds(today - timedelta(days=1), tz)
        return TimeWindow(s, e, "yesterday")

    m_days = re.search(r"\b(\d+)\s+days?\s+ago\b", q)
    if m_days:
        days = int(m_days.group(1))
        s, e = _local_day_bounds(today - timedelta(days=days), tz)
        return TimeWindow(s, e, f"{days} days ago")

    m_weeks = re.search(r"\b(\d+)\s+weeks?\s+ago\b", q)
    if m_weeks:
        weeks = int(m_weeks.group(1))
        target = today - timedelta(days=7 * weeks)
        start_d = target - timedelta(days=3)
        end_d = target + timedelta(days=3)
        s, _ = _local_day_bounds(start_d, tz)
        _, e = _local_day_bounds(end_d, tz)
        return TimeWindow(s, e, f"around {weeks} week(s) ago")

    if re.search(r"\bthis week\b", q):
        monday = today - timedelta(days=today.weekday())
        s, _ = _local_day_bounds(monday, tz)
        return TimeWindow(s, now_local.astimezone(timezone.utc), "this week")

    if re.search(r"\blast week\b", q):
        this_monday = today - timedelta(days=today.weekday())
        last_monday = this_monday - timedelta(days=7)
        last_sunday = this_monday - timedelta(days=1)
        s, _ = _local_day_bounds(last_monday, tz)
        _, e = _local_day_bounds(last_sunday, tz)
        return TimeWindow(s, e, "last week")

    if re.search(r"\bthis month\b", q):
        first_day = today.replace(day=1)
        s, _ = _local_day_bounds(first_day, tz)
        return TimeWindow(s, now_local.astimezone(timezone.utc), "this month")

    if re.search(r"\blast month\b", q):
        first_this = today.replace(day=1)
        last_prev = first_this - timedelta(days=1)
        first_prev = last_prev.replace(day=1)
        s, _ = _local_day_bounds(first_prev, tz)
        _, e = _local_day_bounds(last_prev, tz)
        return TimeWindow(s, e, "last month")

    # Weekday expressions: "last Tuesday", "on Tuesday"
    m_wd = re.search(r"\b(?:last|past|on)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", q)
    if m_wd:
        wd_idx = WEEKDAYS[m_wd.group(1)]
        delta = (today.weekday() - wd_idx) % 7
        if delta == 0:
            delta = 7
        target_day = today - timedelta(days=delta)
        s, e = _local_day_bounds(target_day, tz)
        return TimeWindow(s, e, f"last {m_wd.group(1).title()}")

    # Month expressions: "in October", "in October 2026"
    month_pattern = "|".join(MONTHS.keys())
    m_mo = re.search(rf"\b(?:in|from|during)\s+({month_pattern})(?:\s+(\d{{4}}))?\b", q)
    if m_mo:
        month_num = MONTHS[m_mo.group(1)]
        if m_mo.group(2):
            year = int(m_mo.group(2))
        else:
            year = today.year if month_num <= today.month else today.year - 1
        first_day = today.replace(year=year, month=month_num, day=1)
        if month_num == 12:
            next_first = first_day.replace(year=year + 1, month=1, day=1)
        else:
            next_first = first_day.replace(month=month_num + 1, day=1)
        last_day = next_first - timedelta(days=1)
        s, _ = _local_day_bounds(first_day, tz)
        _, e = _local_day_bounds(last_day, tz)
        return TimeWindow(s, e, f"{m_mo.group(1).title()} {year}")

    # Explicit ISO date: YYYY-MM-DD
    m_iso = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", q)
    if m_iso:
        try:
            d = datetime.strptime(m_iso.group(1), "%Y-%m-%d").date()
            s, e = _local_day_bounds(d, tz)
            return TimeWindow(s, e, m_iso.group(1))
        except ValueError:
            pass

    if re.search(r"\bthis year\b", q):
        first_day = today.replace(month=1, day=1)
        s, _ = _local_day_bounds(first_day, tz)
        return TimeWindow(s, now_local.astimezone(timezone.utc), f"this year ({today.year})")

    if re.search(r"\blast year\b", q):
        last_yr = today.year - 1
        first_day = today.replace(year=last_yr, month=1, day=1)
        last_day = today.replace(year=last_yr, month=12, day=31)
        s, _ = _local_day_bounds(first_day, tz)
        _, e = _local_day_bounds(last_day, tz)
        return TimeWindow(s, e, f"last year ({last_yr})")

    m_months = re.search(r"\b(?:past|last)\s+(\d+)\s+months?\b", q)
    if m_months:
        months = max(1, min(60, int(m_months.group(1))))
        start_d = today - timedelta(days=30 * months)
        s, _ = _local_day_bounds(start_d, tz)
        return TimeWindow(s, now_local.astimezone(timezone.utc), f"past {months} month(s)")

    m_yr = re.search(r"\b(?:in|during|from)\s+(20\d{2}|19\d{2})\b", q)
    if m_yr:
        yr = int(m_yr.group(1))
        first_day = today.replace(year=yr, month=1, day=1)
        last_day = today.replace(year=yr, month=12, day=31)
        s, _ = _local_day_bounds(first_day, tz)
        _, e = _local_day_bounds(last_day, tz)
        return TimeWindow(s, e, f"{yr}")

    return None


def _base_note_filters(
    user_id: uuid.UUID,
    time_window: TimeWindow | None = None,
    scope_type: str | None = None,
    scope_value: str | None = None,
    scope_note_id: uuid.UUID | None = None,
) -> list[Any]:
    filters: list[Any] = [Note.user_id == user_id, Note.deleted_at.is_(None)]
    if time_window is not None:
        filters.append(Note.created_at >= time_window.start_utc)
        filters.append(Note.created_at <= time_window.end_utc)
    if scope_note_id is not None:
        filters.append(Note.id == scope_note_id)
    if scope_type and scope_value:
        val_norm = " ".join(scope_value.strip().lower().split())
        if scope_type == "note":
            try:
                filters.append(Note.id == uuid.UUID(scope_value))
            except ValueError:
                pass
        elif scope_type == "author":
            filters.append(func.lower(func.coalesce(Note.author_or_speaker, "")) == val_norm)
        elif scope_type == "source":
            filters.append(func.lower(func.coalesce(Note.source_title, "")) == val_norm)
        elif scope_type == "topic":
            subq = (
                select(NoteEntity.note_id)
                .join(Entity, Entity.id == NoteEntity.entity_id)
                .where(
                    NoteEntity.user_id == user_id,
                    Entity.entity_type == "topic",
                    Entity.normalized_name == val_norm,
                )
            )
            filters.append(Note.id.in_(subq))
    return filters


def hybrid_retrieve_notes(
    db: Session,
    user: User,
    query: str,
    *,
    limit: int = 8,
    pool_limit: int = 25,
    scope_type: str | None = None,
    scope_value: str | None = None,
    scope_note_id: uuid.UUID | None = None,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    now_utc: datetime | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    run_t0: float | None = None,
) -> tuple[list[tuple[Note, float, dict[str, Any]]], TimeWindow | None]:
    """
    Hybrid user-scoped retrieval:
      1. pgvector cosine similarity across note_chunks
      2. Postgres full-text search (tsvector 'simple')
      3. pg_trgm fuzzy word_similarity + similarity
    Merged via Reciprocal Rank Fusion (RRF, k=60).
    """
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    t0 = run_t0 if run_t0 is not None else pytime.monotonic()

    def emit(
        stage: str,
        status: str,
        detail: str | None = None,
        *,
        trace_line: str | None = None,
        ephemeral_delta: bool = False,
        **extra: Any,
    ) -> None:
        if on_progress is None:
            return
        payload: dict[str, Any] = {
            "stage": stage,
            "status": status,
            "provider": cfg.active_ai_provider,
            "model": cfg.active_chat_model,
            "elapsed_ms": int((pytime.monotonic() - t0) * 1000),
            **extra,
        }
        if detail:
            payload["detail"] = detail
        if trace_line:
            payload["trace_line"] = trace_line
        if ephemeral_delta:
            payload["ephemeral_delta"] = True
        on_progress(payload)

    time_win = parse_time_filter(query, user.timezone, now_utc=now_utc)
    scope_desc = f"{scope_type}={scope_value}" if scope_type and scope_value else "all_memories"
    emit(
        "Parsing query",
        "completed",
        f"Scope: {scope_desc}" + (f" · Time filter: {time_win.description}" if time_win else ""),
        trace_line=(
            f"[scope] Parsed query ({len(query)} chars, {scope_desc}"
            + (f", window={time_win.description}" if time_win else "")
            + ")"
        ),
    )

    base_filters = _base_note_filters(
        user.id,
        time_window=time_win,
        scope_type=scope_type,
        scope_value=scope_value,
        scope_note_id=scope_note_id,
    )

    # 1. Vector signal (scoped to matching embedding model + dimensionality; uses HNSW partial index when dim==768)
    vector_ranked: list[tuple[uuid.UUID, float]] = []
    resolved_embed_name, resolved_vector_mode = gem.resolved_embed_model()
    emit(
        "Embedding query",
        "in_progress",
        f"Encoding query into {cfg.gemini_embed_dim}d {resolved_vector_mode} vector via {resolved_embed_name}...",
        embed_model=resolved_embed_name,
    )
    emb_t0 = pytime.monotonic()
    try:
        check_and_consume_ai_call(db, user, calls=1, settings=cfg)
        q_vec, q_model, q_dim = gem.embed_text(query, task_type="RETRIEVAL_QUERY")
        col_expr = cast(NoteChunk.embedding, Vector(768)) if q_dim == 768 else NoteChunk.embedding
        dist_expr = col_expr.cosine_distance(q_vec)
        vec_rows = db.execute(
            select(NoteChunk.note_id, func.min(dist_expr).label("min_dist"))
            .join(Note, Note.id == NoteChunk.note_id)
            .where(
                *base_filters,
                NoteChunk.user_id == user.id,
                NoteChunk.embedding.is_not(None),
                NoteChunk.embedding_model == q_model,
                NoteChunk.embedding_dim == q_dim,
            )
            .group_by(NoteChunk.note_id)
            .order_by(text("min_dist ASC"))
            .limit(25)
        ).fetchall()
        for nid, min_dist in vec_rows:
            sim = max(0.0, 1.0 - float(min_dist or 1.0))
            vector_ranked.append((nid, sim))
        emb_ms = int((pytime.monotonic() - emb_t0) * 1000)
        mode_tag = "lexical hash" if q_model.startswith("local-ngram-") else "neural dense"
        emit(
            "Embedding query",
            "completed",
            f"Encoded query into {q_dim}d {mode_tag} vector ({q_model}) in {emb_ms}ms.",
            trace_line=f"[vector] Query encoded -> {q_dim}d {mode_tag} ({q_model}), vector_hits={len(vector_ranked)} in {emb_ms}ms",
            embed_model=q_model,
        )
    except GeminiUnavailableError as exc:
        logger.warning("Vector search skipped due to AI unavailability: %s", exc)
        db.rollback()
        emit(
            "Embedding query",
            "completed",
            "Skipped neural vector step; using lexical + trigram retrieval.",
            trace_line="[warn] Vector step skipped (using PostgreSQL FTS + pg_trgm fallback)",
        )

    search_t0 = pytime.monotonic()
    emit(
        "Hybrid search",
        "in_progress",
        "Merging pgvector, PostgreSQL tsvector, and pg_trgm ranks via RRF...",
    )

    # 2. Full-text search ('simple' config for multilingual text)
    fts_ranked: list[tuple[uuid.UUID, float]] = []
    cleaned_q = re.sub(r"[^\w\s'-]", " ", query).strip()
    if cleaned_q:
        ts_query = func.websearch_to_tsquery("simple", cleaned_q)
        rank_expr = func.ts_rank_cd(Note.search_tsv, ts_query)
        fts_rows = db.execute(
            select(Note.id, rank_expr.label("fts_rank"))
            .where(*base_filters, Note.search_tsv.op("@@")(ts_query))
            .order_by(text("fts_rank DESC"))
            .limit(25)
        ).fetchall()
        for nid, rk in fts_rows:
            fts_ranked.append((nid, float(rk or 0.0)))

        # Also run OR-joined token tsquery if strict AND returned very few results
        if len(fts_ranked) < 5:
            raw_tokens = [t for t in cleaned_q.split() if len(t) >= 3]
            content_tokens = [t for t in raw_tokens if t.lower() not in _QUERY_STOPWORDS]
            tokens = (content_tokens or raw_tokens)[:10]
            if tokens:
                or_expr = " | ".join(tokens)
                or_tsq = func.to_tsquery("simple", or_expr)
                or_rank = func.ts_rank_cd(Note.search_tsv, or_tsq)
                existing_ids = {r[0] for r in fts_ranked}
                or_rows = db.execute(
                    select(Note.id, or_rank.label("fts_rank"))
                    .where(*base_filters, Note.search_tsv.op("@@")(or_tsq))
                    .order_by(text("fts_rank DESC"))
                    .limit(25)
                ).fetchall()
                for nid, rk in or_rows:
                    if nid not in existing_ids:
                        fts_ranked.append((nid, float(rk or 0.0) * 0.7))

    # 3. pg_trgm fuzzy similarity (full query + keyword word_similarity for misspelled/half-remembered quotes)
    trgm_ranked: list[tuple[uuid.UUID, float]] = []
    if cleaned_q:
        raw_trgm_tokens = [t for t in cleaned_q.split() if len(t) >= 4]
        content_trgm_tokens = [t for t in raw_trgm_tokens if t.lower() not in _QUERY_STOPWORDS]
        tokens = (content_trgm_tokens or raw_trgm_tokens)[:6]
        sim_terms = [
            func.word_similarity(cleaned_q, Note.raw_text),
            func.word_similarity(cleaned_q, func.coalesce(Note.title, "")),
            func.similarity(cleaned_q, func.coalesce(Note.title, "")),
            func.word_similarity(cleaned_q, func.coalesce(Note.author_or_speaker, "")),
            func.word_similarity(cleaned_q, func.coalesce(Note.source_title, "")),
        ]
        # Average word_similarity of long query tokens catches multi-word typos inside longer notes
        if tokens:
            token_sum = sum(func.word_similarity(tok, Note.raw_text) for tok in tokens) / float(len(tokens))
            sim_terms.append(token_sum)

        best_trgm = func.greatest(*sim_terms)
        trgm_rows = db.execute(
            select(Note.id, best_trgm.label("trgm_score"))
            .where(*base_filters, best_trgm > 0.14)
            .order_by(text("trgm_score DESC"))
            .limit(25)
        ).fetchall()
        for nid, sc in trgm_rows:
            trgm_ranked.append((nid, float(sc or 0.0)))

    # Reciprocal Rank Fusion (k=60)
    k = 60.0
    rrf_scores: dict[uuid.UUID, float] = {}
    signals: dict[uuid.UUID, dict[str, Any]] = {}

    for signal_name, ranked_list in (("vector", vector_ranked), ("fts", fts_ranked), ("trigram", trgm_ranked)):
        for idx, (nid, raw_score) in enumerate(ranked_list):
            rrf_scores[nid] = rrf_scores.get(nid, 0.0) + 1.0 / (k + idx + 1)
            signals.setdefault(nid, {})[signal_name] = round(raw_score, 4)

    # If scoped query with time_window or explicit scope yielded 0 from lexical/vector, include top scoped notes directly
    if not rrf_scores and (time_win is not None or scope_note_id is not None or scope_type is not None):
        fallback_ids = db.execute(
            select(Note.id)
            .where(*base_filters)
            .order_by(Note.created_at.desc())
            .limit(limit)
        ).scalars().all()
        for idx, nid in enumerate(fallback_ids):
            rrf_scores[nid] = 1.0 / (k + idx + 1)
            signals[nid] = {"filter_match": 1.0}

    if not rrf_scores:
        search_ms = int((pytime.monotonic() - search_t0) * 1000)
        emit(
            "Hybrid search",
            "completed",
            f"Scanned PostgreSQL indexes in {search_ms}ms (0 matches).",
            trace_line=f"[postgres] RRF merge completed in {search_ms}ms (0 candidates matched)",
        )
        return [], time_win

    pool_target = max(limit, pool_limit)
    ordered_ids = sorted(rrf_scores.keys(), key=lambda nid: rrf_scores[nid], reverse=True)[:pool_target]
    notes_by_id = {
        n.id: n
        for n in db.execute(
            select(Note).where(Note.user_id == user.id, Note.deleted_at.is_(None), Note.id.in_(ordered_ids))
        ).scalars().all()
    }

    raw_pool: list[tuple[Note, float, dict[str, Any]]] = []
    for nid in ordered_ids:
        if nid in notes_by_id:
            raw_pool.append((notes_by_id[nid], rrf_scores[nid], signals.get(nid, {})))

    results = rerank_candidates(query, raw_pool, limit=limit)
    search_ms = int((pytime.monotonic() - search_t0) * 1000)
    top_rerank = results[0][1] if results else 0.0
    emit(
        "Hybrid search",
        "completed",
        f"RRF pool ({len(raw_pool)}) reranked to top {len(results)} candidate(s) in {search_ms}ms.",
        trace_line=(
            f"[rerank] RRF top-{len(raw_pool)} (vec={len(vector_ranked)}, fts={len(fts_ranked)}, trgm={len(trgm_ranked)}) "
            f"-> Stage-2 top-{len(results)} (best={top_rerank:.3f}) in {search_ms}ms"
        ),
        candidates=len(results),
    )
    return results, time_win


def _format_local_dt(dt: datetime | None, tz_name: str) -> str | None:
    if dt is None:
        return None
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    return dt.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z")


def _compute_heuristic_confidence(score: float, sig: dict[str, Any]) -> tuple[str, str]:
    vec = sig.get("vector", 0.0)
    trgm = sig.get("trigram", 0.0)
    fts = sig.get("fts", 0.0)
    hits = sum(1 for k in ("vector", "fts", "trigram") if sig.get(k, 0.0) > 0)
    if hits >= 2 or vec >= 0.72 or trgm >= 0.52 or fts >= 0.15:
        return "high", "Strong semantic and lexical alignment with your note."
    if vec >= 0.45 or trgm >= 0.30 or hits >= 1:
        return "medium", "Partial phrase or semantic overlap with your note."
    return "low", "Weak overlap; shown as a possible lead."


def _note_human_label(note: Note, tz_name: str) -> str:
    title = (note.title or "").strip()
    if title:
        return f'"{title}"'
    saved = _format_local_dt(note.created_at, tz_name) or "earlier"
    return f"memory from {saved}"


def _sanitize_uuid_references(
    text_val: str | None,
    notes_map: dict[str, Note],
    tz_name: str,
) -> str:
    if not text_val:
        return ""
    out = text_val
    for nid, note in notes_map.items():
        label = _note_human_label(note, tz_name)
        out = re.sub(
            rf"(?i)\bnotes?(?:_id|\s+id)?\s*[:=]?\s*\(?\s*{re.escape(nid)}\s*\)?",
            f"note {label}",
            out,
        )
        out = re.sub(rf"\(?\s*{re.escape(nid)}\s*\)?", label, out)
    # Catch any stray UUID hashes that weren't directly in notes_map
    out = re.sub(
        r"(?i)\bnotes?(?:_id|\s+id)?\s*[:=]?\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
        "saved memory",
        out,
    )
    out = re.sub(
        r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b",
        "saved memory",
        out,
    )
    return out


def recall_history_to_dict(row: RecallHistory, tz_name: str) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "asked_at": _format_local_dt(row.created_at, tz_name) or row.created_at.isoformat(),
        "created_at": row.created_at.isoformat(),
        "query": row.query,
        "scope_mode": row.scope_mode,
        "scope_label": row.scope_label,
        "selected_author": row.selected_author or "",
        "selected_note_id": str(row.selected_note_id) if row.selected_note_id else "",
        "extra_scope_type": row.extra_scope_type,
        "extra_scope_value": row.extra_scope_value,
        "allow_general": row.allow_general,
        "result": row.response_payload,
    }


def record_recall_history(
    db: Session,
    user: User,
    *,
    query: str,
    scope_mode: str,
    scope_label: str,
    selected_author: str | None,
    selected_note_id: uuid.UUID | None,
    extra_scope_type: str | None,
    extra_scope_value: str | None,
    allow_general: bool,
    response_payload: dict[str, Any],
) -> dict[str, Any]:
    row = RecallHistory(
        user_id=user.id,
        query=query,
        scope_mode=scope_mode or "all",
        scope_label=scope_label or "All memories",
        selected_author=selected_author or None,
        selected_note_id=selected_note_id,
        extra_scope_type=extra_scope_type or None,
        extra_scope_value=extra_scope_value or None,
        allow_general=allow_general,
        response_payload=response_payload,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return recall_history_to_dict(row, user.timezone)


def list_recall_history(db: Session, user: User, limit: int = 100) -> list[dict[str, Any]]:
    rows = db.execute(
        select(RecallHistory)
        .where(RecallHistory.user_id == user.id)
        .order_by(RecallHistory.created_at.desc())
        .limit(limit)
    ).scalars().all()
    return [recall_history_to_dict(r, user.timezone) for r in rows]


def delete_recall_history_item(db: Session, user: User, history_id: uuid.UUID) -> bool:
    res = db.execute(
        delete(RecallHistory).where(
            RecallHistory.id == history_id,
            RecallHistory.user_id == user.id,
        )
    )
    db.commit()
    return (res.rowcount or 0) > 0


def clear_recall_history(db: Session, user: User) -> int:
    res = db.execute(delete(RecallHistory).where(RecallHistory.user_id == user.id))
    db.commit()
    return int(res.rowcount or 0)


def answer_recall_query(
    db: Session,
    user: User,
    query: str,
    *,
    allow_general_knowledge: bool = False,
    mode: str = "auto",
    scope_type: str | None = None,
    scope_value: str | None = None,
    scope_note_id: uuid.UUID | None = None,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    run_t0: float | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    t0 = run_t0 if run_t0 is not None else pytime.monotonic()
    route = classify_recall_intent(query, explicit_mode=mode)

    def emit(
        stage: str,
        status: str,
        detail: str | None = None,
        *,
        trace_line: str | None = None,
        ephemeral_delta: bool = False,
        **extra: Any,
    ) -> None:
        if on_progress is None:
            return
        payload: dict[str, Any] = {
            "stage": stage,
            "status": status,
            "provider": cfg.active_ai_provider,
            "model": cfg.active_chat_model,
            "elapsed_ms": int((pytime.monotonic() - t0) * 1000),
            **extra,
        }
        if detail:
            payload["detail"] = detail
        if trace_line:
            payload["trace_line"] = trace_line
        if ephemeral_delta:
            payload["ephemeral_delta"] = True
        on_progress(payload)

    # Path B: SQL Counting, Enumeration & Entity Aggregation (uncapped across all matching notes)
    if route == "analytics":
        time_win = parse_time_filter(query, user.timezone, now_utc=now_utc)
        scope_desc = f"{scope_type}={scope_value}" if scope_type and scope_value else "all_memories"
        emit(
            "Parsing query",
            "completed",
            f"Route: SQL Analytics · Scope: {scope_desc}"
            + (f" · Time filter: {time_win.description}" if time_win else ""),
            trace_line=(
                f"[router] Selected SQL Analytics path ({len(query)} chars, {scope_desc}"
                + (f", window={time_win.description}" if time_win else "")
                + ")"
            ),
        )
        base_filters = _base_note_filters(
            user.id,
            time_window=time_win,
            scope_type=scope_type,
            scope_value=scope_value,
            scope_note_id=scope_note_id,
        )
        embed_name, embed_mode = gem.resolved_embed_model()
        emit(
            "Embedding query",
            "in_progress",
            f"Preparing uncapped vector + metadata scan ({embed_name})...",
            embed_model=embed_name,
        )
        search_t0 = pytime.monotonic()
        matched_notes, analytics_sigs, target_media, wants_watchlist = gather_uncapped_analytics_notes(
            db,
            user,
            query,
            base_filters,
            gem=gem,
            settings=cfg,
            max_notes=500,
        )
        emit(
            "Embedding query",
            "completed",
            f"Scanned embeddings & indexes across {embed_mode} mode ({embed_name}).",
            trace_line=f"[vector] Uncapped analytics similarity scan via {embed_name} ({embed_mode})",
            embed_model=embed_name,
        )
        search_ms = int((pytime.monotonic() - search_t0) * 1000)
        emit(
            "Hybrid search",
            "completed",
            f"Found {len(matched_notes)} uncapped candidate(s) in {search_ms}ms (no Top-6 limit).",
            trace_line=f"[postgres] Uncapped SQL + entity scan returned {len(matched_notes)} notes in {search_ms}ms",
            candidates=len(matched_notes),
        )

        if not matched_notes:
            lit_q = extract_literal_term_query(query)
            window_phrase_empty = f" in {time_win.description}" if time_win else ""
            empty_msg = (
                f'You did not use **"{lit_q}"** in any saved note{window_phrase_empty}.'
                if lit_q
                else "I couldn't find any matching memories in this timeframe or scope."
            )
            emit(
                "Synthesizing answer",
                "completed",
                "0 matching notes found in this scope/timeframe.",
                trace_line="[analytics] Count result: 0 notes, 0 unique items",
            )
            return {
                "status": "not_found",
                "route": "analytics",
                "message": empty_msg,
                "time_filter": time_win.description if time_win else None,
                "analytics": {
                    "route": "analytics",
                    "literal_term": lit_q,
                    "total_matching_notes": 0,
                    "unique_items_count": 0,
                    "untitled_count": 0,
                    "excluded_watchlist_count": 0,
                    "metric_label": f'occurrences of "{lit_q}"' if lit_q else "unique items",
                    "unique_items": [],
                },
                "diagnostics": {
                    "route": "analytics",
                    "pool_candidates": 0,
                    "final_candidates": 0,
                    "embed_model": embed_name,
                },
                "matches": [],
                "closest_matches": [],
                "general_knowledge": None,
            }

        confirmed, analytics_payload = verify_and_aggregate_analytics(
            db,
            user,
            query,
            matched_notes,
            analytics_sigs,
            target_media=target_media,
            wants_watchlist=wants_watchlist,
            gem=gem,
            settings=cfg,
            format_dt=_format_local_dt,
            emit=emit,
        )

        total_n = analytics_payload["total_matching_notes"]
        uniq_n = analytics_payload["unique_items_count"]
        untitled_n = analytics_payload["untitled_count"]
        excl_n = analytics_payload["excluded_watchlist_count"]
        metric_label = analytics_payload["metric_label"]
        lit_term = analytics_payload.get("literal_term")
        window_phrase = f" in {time_win.description}" if time_win else ""

        if total_n == 0:
            overview = (
                f'You did not use **"{lit_term}"** in any saved note{window_phrase}.'
                if lit_term
                else (
                    f"I scanned {len(matched_notes)} candidate note(s){window_phrase}, "
                    + (
                        f"and {excl_n} appeared to be future watchlist/planned notes rather than watched/completed entries."
                        if excl_n > 0
                        else "but none matched your query criteria."
                    )
                )
            )
            status_str = "not_found"
        else:
            named_items = analytics_payload["unique_items"]
            if lit_term:
                overview = f'You used **"{lit_term}"** **{uniq_n} time(s)** across **{total_n} matching note(s)**{window_phrase}.'
                excerpt_lines = []
                for it in named_items[:15]:
                    snips = " / ".join(f'"{s}"' for s in (it.get("snippets") or [])[:2])
                    line = f"- **{it['title']}** ({it['note_count']} time{'s' if it['note_count'] != 1 else ''})"
                    if snips:
                        line += f": {snips}"
                    excerpt_lines.append(line)
                if excerpt_lines:
                    overview += "\n\n" + "\n".join(excerpt_lines)
            elif metric_label == "notes":
                note_word = "note" if total_n == 1 else "notes"
                overview = f"You saved **{total_n} memory {note_word}**{window_phrase}."
            else:
                singular_map = {
                    "unique movies": ("movie", "movies"),
                    "unique series": ("series", "series"),
                    "unique books": ("book", "books"),
                    "unique podcasts": ("podcast", "podcasts"),
                    "unique videos": ("video", "videos"),
                    "unique articles": ("article", "articles"),
                    "unique items": ("item", "items"),
                }
                sing, plur = singular_map.get(metric_label, (metric_label.replace("unique ", ""), metric_label.replace("unique ", "")))
                item_word = sing if uniq_n == 1 else plur
                note_word = "note" if total_n == 1 else "notes"
                parts = [
                    f"Across **{total_n} matching {note_word}**{window_phrase}, you have **{uniq_n} distinct titled {item_word}**"
                ]
                if untitled_n > 0:
                    un_word = "note" if untitled_n == 1 else "notes"
                    parts.append(f"plus **{untitled_n} untitled {target_media or 'memory'} {un_word}**")
                overview = " ".join(parts) + "."
                if excl_n > 0:
                    ex_word = "note was" if excl_n == 1 else "notes were"
                    overview += f" ({excl_n} watchlist/planned {ex_word} excluded from your completed count.)"
                if named_items:
                    listed_parts: list[str] = []
                    for it in named_items[:15]:
                        bit = f"{it['title']}"
                        if it.get("author_or_speaker"):
                            bit += f" ({it['author_or_speaker']})"
                        if it["note_count"] > 1:
                            bit += f" — {it['note_count']} notes"
                        listed_parts.append(bit)
                    suffix = f", and {len(named_items) - 15} more" if len(named_items) - 15 > 0 else ""
                    overview += f"\n\nIdentified: {', '.join(listed_parts)}{suffix}."
            status_str = "matched"

        emit(
            "Synthesizing answer",
            "completed",
            f"Aggregated {uniq_n} {metric_label} across {total_n} confirmed note(s).",
            trace_line=f"[analytics] Final count: unique={uniq_n}, total_notes={total_n}, excluded_watchlist={excl_n}",
        )

        notes_map_a = {str(n.id): n for n, _ in confirmed}
        cards_a = []
        for note, verdict in confirmed[:15]:
            card_src_url = note.source_url or extract_first_url(note.raw_text)
            cand_src_label = (verdict.item_title or note.source_title or "").strip()
            if cand_src_label and is_http_url(cand_src_label):
                if not card_src_url:
                    card_src_url = cand_src_label
                cand_src_label = note.source_title if (note.source_title and not is_http_url(note.source_title)) else ""
            cards_a.append(
                {
                    "note_id": str(note.id),
                    "original_text": note.raw_text,
                    "short_summary": _sanitize_uuid_references(
                        note.summary or note.raw_text[:220], notes_map_a, user.timezone
                    ),
                    "author_or_speaker": note.author_or_speaker or "not recorded",
                    "source_title": cand_src_label or "not recorded",
                    "source_url": card_src_url,
                    "note_type": note.note_type or "not recorded",
                    "saved_at": _format_local_dt(note.created_at, user.timezone),
                    "edited_at": _format_local_dt(note.updated_at, user.timezone) if note.updated_at else None,
                    "confidence": "high",
                    "confidence_reason": verdict.reason or "Confirmed by SQL & entity analytics pass.",
                    "label": "watchlist" if verdict.activity_status == "planned_or_watchlist" else None,
                    "title": note.title,
                    "signals": analytics_sigs.get(note.id, {}),
                }
            )

        return {
            "status": status_str,
            "route": "analytics",
            "message": overview,
            "time_filter": time_win.description if time_win else None,
            "analytics": analytics_payload,
            "diagnostics": {
                "route": "analytics",
                "scanned_candidates": len(matched_notes),
                "confirmed_notes": total_n,
                "unique_items_count": uniq_n,
                "embed_model": embed_name,
            },
            "matches": cards_a,
            "closest_matches": [],
            "general_knowledge": None,
        }

    # Path A (Focused Top-6 / Reranked Top-25) & Path C (Deep Reflection / Map-Reduce)
    is_deep = route == "deep"
    target_limit = 60 if is_deep else (12 if scope_type in ("author", "source", "topic") else 6)
    target_pool = 60 if is_deep else 25

    retrieved, time_win = hybrid_retrieve_notes(
        db,
        user,
        query,
        limit=target_limit,
        pool_limit=target_pool,
        scope_type=scope_type,
        scope_value=scope_value,
        scope_note_id=scope_note_id,
        provider=gem,
        settings=cfg,
        on_progress=on_progress,
        run_t0=t0,
        now_utc=now_utc,
    )

    embed_name, _ = gem.resolved_embed_model()

    if not retrieved:
        emit(
            "Synthesizing answer",
            "completed",
            "No candidate notes matched this scope.",
            trace_line="[ollama] Skipped synthesis (0 matching candidates)",
        )
        return {
            "status": "not_found",
            "route": route,
            "message": "I couldn't find this in your memory.",
            "time_filter": time_win.description if time_win else None,
            "diagnostics": {
                "route": route,
                "final_candidates": 0,
                "embed_model": embed_name,
            },
            "matches": [],
            "closest_matches": [],
            "general_knowledge": None,
        }

    notes_map = {str(n.id): n for n, _, _ in retrieved}
    scores_map = {str(n.id): (sc, sig) for n, sc, sig in retrieved}

    batch_summaries: list[str] | None = None
    synthesis_notes = retrieved
    if is_deep and len(retrieved) > 6:
        batch_size = 12
        total_batches = (len(retrieved) + batch_size - 1) // batch_size
        batch_summaries = []
        emit(
            "Synthesizing answer",
            "in_progress",
            f"Deep Reflection Map-Reduce across {len(retrieved)} memories ({total_batches} batch(es))...",
            trace_line=f"[map-reduce] Map stage across {len(retrieved)} candidates ({total_batches} batch(es))",
        )
        for b_idx in range(total_batches):
            slice_items = retrieved[b_idx * batch_size : (b_idx + 1) * batch_size]
            batch_payload = [
                {
                    "id": str(n.id),
                    "title": n.title,
                    "summary": n.summary,
                    "raw_text": n.raw_text,
                    "author_or_speaker": n.author_or_speaker,
                    "source_title": n.source_title,
                    "saved_at": _format_local_dt(n.created_at, user.timezone),
                }
                for n, _, _ in slice_items
            ]
            try:
                check_and_consume_ai_call(db, user, calls=1, settings=cfg)
                map_res = gem.summarize_map_batch(query, batch_payload, b_idx, total_batches)
                db.commit()
                pts = " | ".join(map_res.key_points[:3])
                batch_summaries.append(f"{map_res.batch_summary}" + (f" Key points: {pts}" if pts else ""))
            except GeminiUnavailableError:
                db.rollback()
                batch_summaries.append(
                    f"Batch {b_idx + 1}: " + "; ".join((n.title or n.raw_text[:60]) for n, _, _ in slice_items[:5])
                )
            emit(
                "Synthesizing answer",
                "in_progress",
                f"Map batch {b_idx + 1}/{total_batches} summarized; running Reduce synthesis...",
                trace_line=f"[map-reduce] Map batch {b_idx + 1}/{total_batches} done",
            )
        synthesis_notes = retrieved[:12]

    candidates_payload = [
        {
            "id": str(n.id),
            "title": n.title,
            "raw_text": n.raw_text,
            "author_or_speaker": n.author_or_speaker,
            "source_title": n.source_title,
            "note_type": n.note_type,
            "saved_at": _format_local_dt(n.created_at, user.timezone),
        }
        for n, _, _ in synthesis_notes
    ]

    llm_plan: RecallAnswerSchema | None = None
    llm_error: str | None = None
    has_persona = bool((user.about_me or "").strip())
    emit(
        "Synthesizing answer",
        "in_progress",
        f"Streaming synthesis from {cfg.active_chat_model} across {len(candidates_payload)} candidate(s)"
        + (" + About Me portrait..." if has_persona else "..."),
        trace_line=(
            f"[persona] Loaded AI About Me character context ({len((user.about_me or '').strip())} chars)"
            if has_persona
            else "[persona] No About Me portrait synthesized yet (using retrieved candidates only)"
        ),
        phase="connect",
    )
    emit(
        "Synthesizing answer",
        "in_progress",
        f"Streaming synthesis from {cfg.active_chat_model} across {len(candidates_payload)} candidate(s)...",
        trace_line=f"[{cfg.active_ai_provider}] POST /api/chat model={cfg.active_chat_model} route={route} candidates={len(candidates_payload)} stream=true",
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
            trace_msg = f"[{cfg.active_ai_provider}] Warming context for {len(candidates_payload)} note(s) on {cfg.active_chat_model}..."
            is_delta = False
        elif phase == "thinking" and last_phase_logged != "thinking":
            last_phase_logged = "thinking"
            trace_msg = f"[{cfg.active_ai_provider}] Reasoning over matched memories..."
            is_delta = False
        elif phase == "generating" and last_phase_logged != "generating":
            last_phase_logged = "generating"
            trace_msg = f"[{cfg.active_ai_provider}] Streaming synthesized Recall JSON..."
            is_delta = False
        elif phase == "done":
            last_phase_logged = "done"
            trace_msg = (
                f"[{cfg.active_ai_provider}] done_reason={ev.get('done_reason', 'stop')} · "
                f"prompt_tok={ev.get('prompt_eval_count', 0)} · eval_tok={tokens} · "
                f"speed={tok_s:.1f} tok/s · eval={ev.get('eval_ms', inf_ms)}ms"
            )
            is_delta = False

        detail_msg = (
            f"{cfg.active_chat_model} reasoning ({round(inf_ms / 1000, 1)}s · {tokens} tok)..."
            if phase == "thinking"
            else f"{cfg.active_chat_model} synthesizing answer ({tokens} tok · {tok_s:.1f} tok/s · {round(inf_ms / 1000, 1)}s)..."
            if phase == "generating"
            else f"Loading {cfg.active_chat_model} prompt context ({len(candidates_payload)} notes)..."
            if phase == "connect"
            else f"Synthesized answer completed ({tokens} tokens · {tok_s:.1f} tok/s)."
        )
        emit(
            "Synthesizing answer",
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

    synth_t0 = pytime.monotonic()
    try:
        check_and_consume_ai_call(db, user, calls=1, settings=cfg)
        llm_plan = gem.answer_recall_stream(
            query,
            candidates_payload,
            allow_general_knowledge=allow_general_knowledge,
            user_about_me=user.about_me,
            user_name=user.name,
            batch_summaries=batch_summaries,
            on_event=on_model_event,
        )
        db.commit()
        synth_ms = int((pytime.monotonic() - synth_t0) * 1000)
        emit(
            "Synthesizing answer",
            "completed",
            f"Grounded synthesis complete across {len(candidates_payload)} candidate(s) in {round(synth_ms / 1000, 1)}s.",
            trace_line=f"[schema] Validated RecallAnswerSchema in {synth_ms}ms",
        )
    except GeminiUnavailableError as exc:
        db.rollback()
        llm_error = str(exc)
        emit(
            "Synthesizing answer",
            "completed",
            f"Local AI paused ({llm_error[:110]}); showing deterministic hybrid matches.",
            trace_line=f"[warn] AI synthesis paused ({llm_error[:110]}); using hybrid RRF fallback",
        )

    diagnostics_payload = {
        "route": route,
        "pool_limit": target_pool,
        "final_candidates": len(retrieved),
        "map_batches": len(batch_summaries) if batch_summaries else 0,
        "embed_model": embed_name,
        "persona_chars": len((user.about_me or "").strip()),
        "candidates": [
            {
                "note_id": str(n.id),
                "title": n.title or n.raw_text[:40],
                **(sig or {}),
            }
            for n, _, sig in synthesis_notes
        ],
    }

    def build_card(note: Note, confidence: str, reason: str, summary_override: str | None = None, is_closest: bool = False) -> dict[str, Any]:
        clean_summary = _sanitize_uuid_references(
            summary_override or note.summary or (note.raw_text[:220] + ("..." if len(note.raw_text) > 220 else "")),
            notes_map,
            user.timezone,
        )
        clean_reason = _sanitize_uuid_references(reason, notes_map, user.timezone)
        _, note_sigs = scores_map.get(str(note.id), (0.0, {}))
        return {
            "note_id": str(note.id),
            "original_text": note.raw_text,  # Verbatim original text strictly from DB
            "short_summary": clean_summary,
            "author_or_speaker": note.author_or_speaker or "not recorded",
            "source_title": (
                note.source_title
                if (note.source_title and not is_http_url(note.source_title))
                else "not recorded"
            ),
            "source_url": note.source_url or extract_first_url(note.raw_text),
            "note_type": note.note_type or "not recorded",
            "saved_at": _format_local_dt(note.created_at, user.timezone),
            "edited_at": _format_local_dt(note.updated_at, user.timezone) if note.updated_at else None,
            "confidence": confidence,
            "confidence_reason": clean_reason,
            "label": "closest matches, not confirmed" if is_closest else None,
            "title": note.title,
            "signals": note_sigs,
        }

    if llm_plan is not None:
        clean_gk = (
            _sanitize_uuid_references(llm_plan.general_knowledge_addition, notes_map, user.timezone)
            if allow_general_knowledge and llm_plan.general_knowledge_addition
            else None
        )
        if not llm_plan.found_strong_match:
            closest = []
            for n, sc, sig in synthesis_notes[:3]:
                conf, reason = _compute_heuristic_confidence(sc, sig)
                closest.append(build_card(n, "low" if conf == "low" else conf, reason, is_closest=True))
            return {
                "status": "not_found",
                "route": route,
                "message": "I couldn't find this in your memory.",
                "time_filter": time_win.description if time_win else None,
                "diagnostics": diagnostics_payload,
                "matches": [],
                "closest_matches": closest,
                "general_knowledge": (
                    {"label": "Not from your memory", "text": clean_gk}
                    if clean_gk
                    else None
                ),
            }

        cards = []
        seen_ids: set[str] = set()
        for cit in llm_plan.citations:
            if cit.note_id in notes_map and cit.note_id not in seen_ids:
                seen_ids.add(cit.note_id)
                cards.append(
                    build_card(
                        notes_map[cit.note_id],
                        cit.confidence,
                        cit.confidence_reason,
                        summary_override=cit.short_summary,
                    )
                )
        if not cards:
            top_n, top_sc, top_sig = synthesis_notes[0]
            conf, reason = _compute_heuristic_confidence(top_sc, top_sig)
            cards.append(build_card(top_n, conf, reason))

        clean_message = _sanitize_uuid_references(llm_plan.answer_overview, notes_map, user.timezone)

        return {
            "status": "matched",
            "route": route,
            "message": clean_message,
            "time_filter": time_win.description if time_win else None,
            "diagnostics": diagnostics_payload,
            "matches": cards,
            "closest_matches": [],
            "general_knowledge": (
                {"label": "Not from your memory", "text": clean_gk}
                if clean_gk
                else None
            ),
        }

    # Deterministic fallback when Gemini chat is unavailable: still surface grounded hybrid matches!
    cards = []
    strong_found = False
    for n, sc, sig in synthesis_notes[:3]:
        conf, reason = _compute_heuristic_confidence(sc, sig)
        if conf in ("high", "medium"):
            strong_found = True
        cards.append(build_card(n, conf, reason, is_closest=not strong_found))

    if not strong_found:
        return {
            "status": "not_found",
            "route": route,
            "message": "I couldn't find this in your memory.",
            "time_filter": time_win.description if time_win else None,
            "diagnostics": diagnostics_payload,
            "matches": [],
            "closest_matches": cards,
            "general_knowledge": None,
            "llm_degraded": llm_error is not None,
        }

    titles_summary = ", ".join(_note_human_label(n, user.timezone) for n, _, _ in synthesis_notes[:3])
    return {
        "status": "matched",
        "route": route,
        "message": f"Here are the closest matching memories from your notes ({titles_summary}).",
        "time_filter": time_win.description if time_win else None,
        "diagnostics": diagnostics_payload,
        "matches": cards,
        "closest_matches": [],
        "general_knowledge": None,
        "llm_degraded": llm_error is not None,
    }
