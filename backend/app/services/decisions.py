from __future__ import annotations

import logging
import re
import time as pytime
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.models import DecisionSession, Note, User
from app.services.enrichment import check_and_consume_ai_call
from app.services.gemini_client import (
    DecisionAdviceSchema,
    DecisionQuestionsSchema,
    GeminiProvider,
    GeminiUnavailableError,
    extract_first_url,
    get_gemini_provider,
    is_http_url,
)
from app.services.recall_analytics import _STOPWORDS as _QUERY_STOPWORDS
from app.services.retrieval import (
    _format_local_dt,
    _sanitize_uuid_references,
    hybrid_retrieve_notes,
)

logger = logging.getLogger("qa1226.decisions")

_EXTRA_STOPWORDS = {
    "would",
    "should",
    "could",
    "react",
    "reaction",
    "situation",
    "handle",
    "deal",
    "decide",
    "decision",
    "think",
    "going",
    "someone",
    "something",
    "anything",
    "really",
    "maybe",
    "about",
    "there",
    "their",
    "they",
    "them",
    "what",
    "when",
    "where",
    "which",
    "while",
    "like",
    "just",
    "does",
    "doing",
    "happens",
    "happened",
    "feel",
    "told",
    "tell",
    "give",
    "make",
    "want",
    "need",
}


def _extract_keywords(text: str, max_terms: int = 12) -> list[str]:
    tokens = re.findall(r"[a-zA-Z0-9'-]+", (text or "").lower())
    seen: set[str] = set()
    out: list[str] = []
    for tok in tokens:
        clean = tok.strip("'-")
        if len(clean) < 3:
            continue
        if clean in _QUERY_STOPWORDS or clean in _EXTRA_STOPWORDS:
            continue
        if clean in seen:
            continue
        seen.add(clean)
        out.append(clean)
        if len(out) >= max_terms:
            break
    return out


def _note_keyword_hits(note: Note, keywords: list[str]) -> list[str]:
    if not keywords:
        return []
    haystack = " ".join(
        [
            note.title or "",
            note.summary or "",
            note.raw_text or "",
            note.author_or_speaker or "",
            note.source_title or "",
            " ".join(note.topics or []),
            " ".join(note.tags or []),
        ]
    ).lower()
    hits: list[str] = []
    for kw in keywords:
        if re.search(rf"\b{re.escape(kw)}", haystack):
            hits.append(kw)
    return hits


def _serialize_matched_note(
    note: Note,
    tz_name: str,
    *,
    matched_keywords: list[str],
    signals: dict[str, Any] | None = None,
) -> dict[str, Any]:
    raw_src = (note.source_title or "").strip()
    src_url = note.source_url or extract_first_url(note.raw_text)
    if raw_src and is_http_url(raw_src):
        if not src_url:
            src_url = raw_src
        raw_src = ""
    raw_text = (note.raw_text or "").strip()
    excerpt = raw_text[:240] + ("..." if len(raw_text) > 240 else "")
    return {
        "note_id": str(note.id),
        "title": (note.title or "").strip() or (raw_text[:48] + ("..." if len(raw_text) > 48 else "")),
        "summary": (note.summary or "").strip(),
        "excerpt": excerpt,
        "author_or_speaker": (note.author_or_speaker or "").strip() or "Self",
        "source_title": raw_src,
        "source_url": src_url,
        "note_type": note.note_type or "thought",
        "saved_at": _format_local_dt(note.created_at, tz_name) or note.created_at.isoformat(),
        "matched_keywords": matched_keywords[:8],
        "signals": signals or {},
    }


def _retrieve_decision_notes(
    db: Session,
    user: User,
    query_text: str,
    *,
    limit: int = 8,
    gem: GeminiProvider,
    settings: Settings,
) -> tuple[list[dict[str, Any]], list[str]]:
    keywords = _extract_keywords(query_text)
    merged: dict[uuid.UUID, tuple[Note, float, dict[str, Any], list[str]]] = {}

    # 1. Hybrid dense + tsvector + trigram search
    try:
        hybrid_rows, _ = hybrid_retrieve_notes(
            db,
            user,
            query_text,
            limit=limit,
            pool_limit=25,
            provider=gem,
            settings=settings,
            on_progress=None,
        )
        for rank, (note, score, sig) in enumerate(hybrid_rows):
            kw_hits = _note_keyword_hits(note, keywords)
            merged[note.id] = (note, float(score or 0.0) + max(0.0, 0.25 - rank * 0.02), dict(sig or {}), kw_hits)
    except Exception as exc:
        logger.warning("Decision Maker hybrid search fallback triggered: %s", exc)
        db.rollback()

    # 2. Exact keyword scan boost so literal keywords from the situation or answers are never missed
    if keywords:
        active_notes = db.execute(
            select(Note)
            .where(Note.user_id == user.id, Note.deleted_at.is_(None))
            .order_by(Note.importance.desc().nullslast(), Note.created_at.desc())
            .limit(200)
        ).scalars().all()
        for note in active_notes:
            kw_hits = _note_keyword_hits(note, keywords)
            if not kw_hits:
                continue
            kw_score = len(kw_hits) * 0.18 + (0.05 if note.is_pinned else 0.0)
            if note.id in merged:
                existing_note, existing_score, sig, prev_hits = merged[note.id]
                all_hits = list(dict.fromkeys([*prev_hits, *kw_hits]))
                sig["keyword_hits"] = len(all_hits)
                merged[note.id] = (existing_note, existing_score + kw_score, sig, all_hits)
            else:
                merged[note.id] = (note, kw_score, {"keyword_hits": len(kw_hits)}, kw_hits)

    # 3. If still empty, bring in a couple of highest-importance recent personal notes as baseline context
    if not merged:
        top_notes = db.execute(
            select(Note)
            .where(Note.user_id == user.id, Note.deleted_at.is_(None))
            .order_by(Note.is_pinned.desc(), Note.importance.desc().nullslast(), Note.created_at.desc())
            .limit(min(4, limit))
        ).scalars().all()
        for idx, note in enumerate(top_notes):
            merged[note.id] = (note, 0.05 - idx * 0.01, {"baseline": 1.0}, [])

    ranked = sorted(merged.values(), key=lambda tup: tup[1], reverse=True)[:limit]
    serialized = [
        _serialize_matched_note(note, user.timezone, matched_keywords=kw_hits, signals=sig)
        for note, _, sig, kw_hits in ranked
    ]
    return serialized, keywords


def _hydrate_notes_with_raw_text(
    db: Session,
    user: User,
    matched_notes: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Note]]:
    uuids: list[uuid.UUID] = []
    for item in matched_notes:
        try:
            uuids.append(uuid.UUID(str(item.get("note_id"))))
        except Exception:
            continue
    notes_by_id: dict[str, Note] = {}
    if uuids:
        rows = db.execute(
            select(Note).where(
                Note.user_id == user.id,
                Note.deleted_at.is_(None),
                Note.id.in_(uuids),
            )
        ).scalars().all()
        notes_by_id = {str(n.id): n for n in rows}

    enriched: list[dict[str, Any]] = []
    for item in matched_notes:
        nid = str(item.get("note_id") or "")
        row = notes_by_id.get(nid)
        enriched.append(
            {
                **item,
                "raw_text": (row.raw_text if row else item.get("excerpt") or item.get("summary") or ""),
            }
        )
    return enriched, notes_by_id


def _fallback_questions(situation: str) -> list[dict[str, Any]]:
    return [
        {
            "id": "q1",
            "question": "Who else is involved in this situation, and how close are you to them?",
            "why_it_matters": "How you speak to a close friend differs from a coworker or stranger.",
            "suggested_options": ["Close friend or family", "Coworker or boss", "Partner", "Someone I barely know"],
        },
        {
            "id": "q2",
            "question": "How are you feeling about it right now?",
            "why_it_matters": "Strong feelings make it easier to react too fast.",
            "suggested_options": ["Calm and thinking clearly", "Hurt or annoyed", "Angry right now", "Confused or unsure"],
        },
        {
            "id": "q3",
            "question": "What outcome matters most to you here?",
            "why_it_matters": "This helps pick between keeping peace, being honest, or setting a boundary.",
            "suggested_options": ["Protect my peace", "Keep the relationship", "Stand up for myself", "Learn and move on"],
        },
    ]


def _normalize_questions(schema: DecisionQuestionsSchema) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for idx, q in enumerate(schema.questions[:4]):
        q_text = (q.question or "").strip()
        if not q_text:
            continue
        options = [str(opt).strip() for opt in (q.suggested_options or []) if str(opt).strip()][:4]
        out.append(
            {
                "id": f"q{idx + 1}",
                "question": q_text,
                "why_it_matters": (q.why_it_matters or "").strip(),
                "suggested_options": options,
            }
        )
    return out


def _build_default_advice(
    about_me: str,
    matched_notes: list[dict[str, Any]],
    qa_pairs: list[dict[str, str]],
) -> dict[str, Any]:
    top_titles = [m["title"] for m in matched_notes[:3] if m.get("title")]
    answered_count = sum(1 for qa in qa_pairs if (qa.get("answer") or "").strip())
    return {
        "likely_reaction": (
            "Local AI is temporarily unavailable, so I cannot generate a full custom reaction right now. "
            "Based on your saved notes and profile, taking a short pause before answering is the safest first read."
        ),
        "why_based_on_you": (
            f"I matched {len(matched_notes)} relevant note(s)"
            + (f" ({', '.join(top_titles)})" if top_titles else "")
            + (f", loaded your About Me ({len(about_me)} chars)" if about_me else "")
            + (f", and recorded {answered_count} clarifying answer(s)." if answered_count else ".")
        ),
        "recommended_options": [
            {
                "title": "Pause before replying",
                "action": "Take a few minutes (or sleep on it) so you respond calmly instead of reacting in the heat of the moment.",
                "trade_off": "Feels slower at first, but prevents words you might regret later.",
                "is_best": True,
            },
            {
                "title": "Say one calm, honest line",
                "action": "State clearly how the situation feels to you without blaming the other person, and ask one simple question back.",
                "trade_off": "Clear and respectful, though it asks you to be open.",
                "is_best": False,
            },
        ],
        "watch_out_for": "Try retrying once Ollama is back online for personalized advice tailored to your notes.",
        "next_step": "Check that Ollama is running, or write down your first instinct before you reply.",
        "citations": [],
        "llm_degraded": True,
    }


def decision_session_to_dict(row: DecisionSession, tz_name: str) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "situation": row.situation,
        "status": row.status,
        "about_me_used": bool((row.about_me_snapshot or "").strip()),
        "about_me_chars": len((row.about_me_snapshot or "").strip()),
        "matched_notes": row.matched_notes or [],
        "clarifying_questions": row.clarifying_questions or [],
        "user_answers": row.user_answers or [],
        "final_response": row.final_response,
        "model_used": row.model_used,
        "created_at": row.created_at.isoformat(),
        "created_at_local": _format_local_dt(row.created_at, tz_name) or row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
        "updated_at_local": _format_local_dt(row.updated_at, tz_name) or row.updated_at.isoformat(),
    }


def list_decision_sessions(db: Session, user: User, limit: int = 50) -> list[dict[str, Any]]:
    rows = db.execute(
        select(DecisionSession)
        .where(DecisionSession.user_id == user.id)
        .order_by(DecisionSession.updated_at.desc(), DecisionSession.created_at.desc())
        .limit(limit)
    ).scalars().all()
    return [decision_session_to_dict(r, user.timezone) for r in rows]


def get_decision_session(db: Session, user: User, session_id: uuid.UUID) -> DecisionSession | None:
    return db.execute(
        select(DecisionSession).where(
            DecisionSession.id == session_id,
            DecisionSession.user_id == user.id,
        )
    ).scalar_one_or_none()


def delete_decision_session(db: Session, user: User, session_id: uuid.UUID) -> bool:
    res = db.execute(
        delete(DecisionSession).where(
            DecisionSession.id == session_id,
            DecisionSession.user_id == user.id,
        )
    )
    db.commit()
    return (res.rowcount or 0) > 0


def start_decision_session(
    db: Session,
    user: User,
    situation: str,
    *,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    clean_situation = " ".join((situation or "").strip().split())
    t0 = pytime.monotonic()
    active_provider = cfg.active_ai_provider
    active_model = cfg.active_chat_model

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
            "provider": active_provider,
            "model": active_model,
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

    about_me = (user.about_me or "").strip()
    emit(
        "Reading About Me",
        "completed",
        f"Loaded About Me ({len(about_me)} chars)." if about_me else "No About Me yet — using saved notes only.",
        trace_line=f"[persona] About Me snapshot chars={len(about_me)}",
    )

    emit(
        "Searching notes",
        "in_progress",
        "Matching keywords and meaning across your captured notes...",
        trace_line=f"[search] Running keyword + hybrid scan for situation ({len(clean_situation)} chars)",
    )
    matched_notes, keywords = _retrieve_decision_notes(
        db, user, clean_situation, limit=12, gem=gem, settings=cfg
    )
    hydrated_notes, notes_by_id = _hydrate_notes_with_raw_text(db, user, matched_notes)
    emit(
        "Searching notes",
        "completed",
        f"Found {len(matched_notes)} relevant note(s)"
        + (f" · keywords: {', '.join(keywords[:5])}" if keywords else "."),
        trace_line=(
            f"[search] Matched {len(matched_notes)} note(s), keywords={keywords[:6]}"
        ),
        candidates=len(matched_notes),
    )

    current_stage = "Clarifying questions"
    emit(
        current_stage,
        "in_progress",
        f"Asking {active_model} to spot missing details worth clarifying...",
        trace_line=f"[{active_provider}] POST /api/chat model={active_model} task=decision_questions stream=true",
        phase="connect",
    )

    last_phase_logged: str | None = None

    def on_model_event(ev: dict[str, Any]) -> None:
        nonlocal last_phase_logged
        phase = str(ev.get("phase") or "generating")
        tokens = int(ev.get("tokens") or 0)
        tok_s = float(ev.get("tokens_per_sec") or 0.0)
        inf_ms = int(ev.get("elapsed_ms") or 0)
        trace_msg: str | None = None
        is_delta = True
        if phase == "generating" and last_phase_logged != "generating":
            last_phase_logged = "generating"
            trace_msg = f"[{active_provider}] Streaming clarifying questions..."
            is_delta = False
        elif phase == "thinking" and last_phase_logged != "thinking":
            last_phase_logged = "thinking"
            trace_msg = f"[{active_provider}] Reviewing situation against your notes..."
            is_delta = False
        elif phase == "done":
            last_phase_logged = "done"
            trace_msg = f"[{active_provider}] Done ({tokens} tok · {tok_s:.1f} tok/s)"
            is_delta = False
        emit(
            current_stage,
            "in_progress",
            f"{active_model} preparing questions ({tokens} tok · {tok_s:.1f} tok/s)..."
            if phase == "generating"
            else f"Connecting to {active_provider} ({active_model})...",
            trace_line=trace_msg,
            ephemeral_delta=is_delta,
            phase=phase,
            tokens=tokens,
            tokens_per_sec=tok_s,
            inference_ms=inf_ms,
            stream_text=str(ev.get("stream_text") or ""),
            thinking_tail=str(ev.get("thinking_tail") or ""),
        )

    questions: list[dict[str, Any]] = []
    reasoning_summary = ""
    llm_degraded = False
    try:
        check_and_consume_ai_call(db, user, calls=1, settings=cfg)
        q_schema = gem.generate_decision_questions_stream(
            owner_name=(user.name or "").strip(),
            about_me=about_me,
            situation=clean_situation,
            matched_notes=hydrated_notes,
            on_event=on_model_event,
        )
        questions = _normalize_questions(q_schema)
        reasoning_summary = _sanitize_uuid_references(q_schema.reasoning_summary, notes_by_id, user.timezone)
        if q_schema.needs_clarification and not questions:
            questions = _fallback_questions(clean_situation)
        emit(
            current_stage,
            "completed",
            f"Prepared {len(questions)} clarifying question(s)."
            if questions
            else "Your situation already looks clear — ready to suggest reactions.",
            trace_line=f"[decision] Generated {len(questions)} clarifying question(s) (needs_clarification={q_schema.needs_clarification})",
        )
    except GeminiUnavailableError as exc:
        db.rollback()
        llm_degraded = True
        questions = _fallback_questions(clean_situation)
        logger.warning("Decision questions fallback used: %s", exc)
        emit(
            current_stage,
            "completed",
            "Local AI unavailable — using 3 quick default questions so you can keep going.",
            trace_line=f"[warn] Decision questions fallback: {str(exc)[:140]}",
        )

    now_dt = datetime.now(timezone.utc)
    row = DecisionSession(
        user_id=user.id,
        situation=clean_situation,
        status="clarifying",
        about_me_snapshot=about_me,
        matched_notes=matched_notes,
        clarifying_questions=questions,
        user_answers=[],
        final_response=None,
        model_used=active_model if not llm_degraded else "fallback",
        created_at=now_dt,
        updated_at=now_dt,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    payload = decision_session_to_dict(row, user.timezone)
    payload["reasoning_summary"] = reasoning_summary
    payload["llm_degraded"] = llm_degraded
    emit(
        "Ready",
        "completed",
        "Answer what feels helpful (or skip straight to suggestions).",
        trace_line=f"[postgres] Saved DecisionSession {row.id}",
        session=payload,
    )
    return payload


def complete_decision_session(
    db: Session,
    user: User,
    session_id: uuid.UUID,
    answers: list[dict[str, str]],
    *,
    skip_clarifications: bool = False,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    row = get_decision_session(db, user, session_id)
    if row is None:
        raise LookupError("Decision session not found.")

    t0 = pytime.monotonic()
    active_provider = cfg.active_ai_provider
    active_model = cfg.active_chat_model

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
            "provider": active_provider,
            "model": active_model,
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

    answers_by_id = {
        str(a.get("question_id") or "").strip(): str(a.get("answer") or "").strip()
        for a in (answers or [])
    }
    qa_pairs: list[dict[str, str]] = []
    if not skip_clarifications:
        for q in (row.clarifying_questions or []):
            qid = str(q.get("id") or "")
            q_text = str(q.get("question") or "")
            ans_text = answers_by_id.get(qid, "")
            qa_pairs.append({"question_id": qid, "question": q_text, "answer": ans_text})

    about_me = (user.about_me or row.about_me_snapshot or "").strip()
    emit(
        "Reading About Me",
        "completed",
        f"Loaded About Me ({len(about_me)} chars) + {sum(1 for qa in qa_pairs if qa['answer'])} answer(s).",
        trace_line=f"[persona] About Me chars={len(about_me)}, answered={sum(1 for qa in qa_pairs if qa['answer'])}/{len(qa_pairs)}",
    )

    # Second keyword + hybrid pass combining situation + user answers so newly revealed details match notes
    combined_query = row.situation
    non_empty_answers = [qa["answer"] for qa in qa_pairs if qa["answer"]]
    if non_empty_answers:
        combined_query = f"{row.situation} {' '.join(non_empty_answers)}"

    emit(
        "Searching notes",
        "in_progress",
        "Re-scanning notes with your clarifying answers included...",
        trace_line=f"[search] Merging keyword + hybrid matches using situation + {len(non_empty_answers)} answer(s)",
    )
    new_matches, keywords = _retrieve_decision_notes(
        db, user, combined_query, limit=12, gem=gem, settings=cfg
    )
    merged_dict: dict[str, dict[str, Any]] = {}
    for m in [*new_matches, *(row.matched_notes or [])]:
        nid = str(m.get("note_id") or "")
        if not nid:
            continue
        if nid not in merged_dict:
            merged_dict[nid] = dict(m)
        else:
            prev_kw = merged_dict[nid].get("matched_keywords") or []
            cur_kw = m.get("matched_keywords") or []
            merged_dict[nid]["matched_keywords"] = list(dict.fromkeys([*prev_kw, *cur_kw]))[:8]
    final_matched_notes = list(merged_dict.values())[:12]
    hydrated_notes, notes_by_id = _hydrate_notes_with_raw_text(db, user, final_matched_notes)

    emit(
        "Searching notes",
        "completed",
        f"Using {len(final_matched_notes)} matched note(s)"
        + (f" · keywords: {', '.join(keywords[:5])}" if keywords else "."),
        trace_line=f"[search] Final grounded context: {len(final_matched_notes)} note(s), keywords={keywords[:6]}",
        candidates=len(final_matched_notes),
    )

    current_stage = "Building advice"
    emit(
        current_stage,
        "in_progress",
        f"Streaming reaction prediction & options from {active_model}...",
        trace_line=f"[{active_provider}] POST /api/chat model={active_model} task=decision_advice stream=true",
        phase="connect",
    )

    last_phase_logged: str | None = None

    def on_model_event(ev: dict[str, Any]) -> None:
        nonlocal last_phase_logged
        phase = str(ev.get("phase") or "generating")
        tokens = int(ev.get("tokens") or 0)
        tok_s = float(ev.get("tokens_per_sec") or 0.0)
        inf_ms = int(ev.get("elapsed_ms") or 0)
        trace_msg: str | None = None
        is_delta = True
        if phase == "generating" and last_phase_logged != "generating":
            last_phase_logged = "generating"
            trace_msg = f"[{active_provider}] Writing personalized reaction & suggestions..."
            is_delta = False
        elif phase == "thinking" and last_phase_logged != "thinking":
            last_phase_logged = "thinking"
            trace_msg = f"[{active_provider}] Weighing instincts vs healthier reactions..."
            is_delta = False
        elif phase == "done":
            last_phase_logged = "done"
            trace_msg = f"[{active_provider}] Done ({tokens} tok · {tok_s:.1f} tok/s)"
            is_delta = False
        emit(
            current_stage,
            "in_progress",
            f"{active_model} crafting suggestions ({tokens} tok · {tok_s:.1f} tok/s)..."
            if phase == "generating"
            else f"Connecting to {active_provider} ({active_model})...",
            trace_line=trace_msg,
            ephemeral_delta=is_delta,
            phase=phase,
            tokens=tokens,
            tokens_per_sec=tok_s,
            inference_ms=inf_ms,
            stream_text=str(ev.get("stream_text") or ""),
            thinking_tail=str(ev.get("thinking_tail") or ""),
        )

    matched_by_id = {str(m.get("note_id") or ""): m for m in final_matched_notes}
    llm_degraded = False
    try:
        check_and_consume_ai_call(db, user, calls=1, settings=cfg)
        advice: DecisionAdviceSchema = gem.synthesize_decision_advice_stream(
            owner_name=(user.name or "").strip(),
            about_me=about_me,
            situation=row.situation,
            matched_notes=hydrated_notes,
            qa_pairs=qa_pairs,
            on_event=on_model_event,
        )
        options_clean: list[dict[str, Any]] = []
        for opt in (advice.recommended_options or [])[:4]:
            if not (opt.title or "").strip() and not (opt.action or "").strip():
                continue
            options_clean.append(
                {
                    "title": _sanitize_uuid_references(opt.title, notes_by_id, user.timezone).strip(),
                    "action": _sanitize_uuid_references(opt.action, notes_by_id, user.timezone).strip(),
                    "trade_off": _sanitize_uuid_references(opt.trade_off, notes_by_id, user.timezone).strip(),
                    "is_best": bool(opt.is_best),
                }
            )
        if options_clean and not any(o["is_best"] for o in options_clean):
            options_clean[0]["is_best"] = True

        citations_clean: list[dict[str, Any]] = []
        seen_cids: set[str] = set()
        for cit in (advice.citations or []):
            cid = str(cit.note_id or "").strip()
            if cid not in matched_by_id or cid in seen_cids:
                continue
            seen_cids.add(cid)
            meta = matched_by_id[cid]
            citations_clean.append(
                {
                    "note_id": cid,
                    "title": meta.get("title") or "Saved note",
                    "author_or_speaker": meta.get("author_or_speaker") or "Self",
                    "source_title": meta.get("source_title") or "",
                    "source_url": meta.get("source_url"),
                    "saved_at": meta.get("saved_at") or "",
                    "how_it_applies": _sanitize_uuid_references(cit.how_it_applies, notes_by_id, user.timezone).strip(),
                }
            )

        final_response = {
            "likely_reaction": _sanitize_uuid_references(advice.likely_reaction, notes_by_id, user.timezone).strip(),
            "why_based_on_you": _sanitize_uuid_references(advice.why_based_on_you, notes_by_id, user.timezone).strip(),
            "recommended_options": options_clean,
            "watch_out_for": _sanitize_uuid_references(advice.watch_out_for, notes_by_id, user.timezone).strip(),
            "next_step": _sanitize_uuid_references(advice.next_step, notes_by_id, user.timezone).strip(),
            "citations": citations_clean,
            "llm_degraded": False,
        }
        emit(
            current_stage,
            "completed",
            f"Built {len(options_clean)} reaction option(s) grounded in {len(citations_clean)} note(s) + About Me.",
            trace_line=f"[decision] Advice synthesized (options={len(options_clean)}, citations={len(citations_clean)})",
        )
    except GeminiUnavailableError as exc:
        db.rollback()
        llm_degraded = True
        logger.warning("Decision advice fallback used: %s", exc)
        row = get_decision_session(db, user, session_id)
        if row is None:
            raise LookupError("Decision session not found.") from exc
        final_response = _build_default_advice(about_me, final_matched_notes, qa_pairs)
        emit(
            current_stage,
            "completed",
            "Local AI unavailable — showed calm fallback options.",
            trace_line=f"[warn] Decision advice fallback: {str(exc)[:140]}",
        )

    now_dt = datetime.now(timezone.utc)
    row.about_me_snapshot = about_me
    row.matched_notes = final_matched_notes
    row.user_answers = qa_pairs
    row.final_response = final_response
    row.status = "completed"
    row.model_used = active_model if not llm_degraded else "fallback"
    row.updated_at = now_dt
    db.commit()
    db.refresh(row)

    payload = decision_session_to_dict(row, user.timezone)
    emit(
        "Ready",
        "completed",
        "Decision advice saved to your history.",
        trace_line=f"[postgres] Updated DecisionSession {row.id} (status=completed)",
        session=payload,
    )
    return payload
