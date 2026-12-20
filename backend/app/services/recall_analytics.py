from __future__ import annotations

import logging
import re
import time as pytime
import uuid
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import cast, func, select, text
from sqlalchemy.orm import Session

from app.config import Settings
from app.models import Entity, Note, NoteChunk, NoteEntity, User
from app.services.enrichment import check_and_consume_ai_call
from app.services.gemini_client import (
    AnalyticsItemVerdict,
    GeminiProvider,
    GeminiUnavailableError,
    canonical_source_type,
    extract_first_url,
    is_http_url,
)

logger = logging.getLogger("qa1226.recall_analytics")

_STOPWORDS = {
    "how", "many", "much", "what", "which", "who", "whom", "whose", "when", "where", "why",
    "is", "are", "was", "were", "am", "be", "been", "being",
    "have", "has", "had", "did", "do", "does", "doing", "done",
    "the", "a", "an", "and", "or", "but", "not", "nor", "so", "yet", "as", "if",
    "in", "on", "at", "of", "for", "to", "from", "by", "with", "about", "into", "onto", "over", "under", "out", "up", "down", "off",
    "than", "then", "that", "this", "these", "those", "there", "their", "theirs", "them", "they",
    "she", "her", "hers", "he", "him", "his", "it", "its", "you", "your", "yours", "we", "our", "ours",
    "my", "me", "i", "ive", "can", "could", "will", "would", "should", "may", "might", "must", "shall",
    "just", "only", "very", "more", "most", "some", "any", "each", "both", "few", "still", "also", "even", "such", "other", "another",
    "year", "month", "week", "today", "yesterday", "last", "all", "every", "total", "number", "count", "list", "show",
    "summarize", "across", "notes", "memories", "entries", "note", "memory", "wrote", "written", "write",
    "saved", "times", "often", "watched", "watch", "read", "listened", "listen", "seen", "opinion", "thoughts",
    "word", "words", "phrase", "phrases", "term", "terms", "keyword", "keywords",
    "used", "use", "using", "mention", "mentioned", "mentions", "mentioning", "say", "said", "says",
    "talk", "talked", "talking", "spoke", "spoken", "speak", "refer", "referred", "referring", "discussed", "discuss",
    "occur", "occurs", "occurred", "occurrence", "occurrences", "contain", "contains", "contained",
    "include", "includes", "included", "appear", "appears", "appeared",
}

_MEDIA_SYNONYMS: dict[str, tuple[str, ...]] = {
    "movie": ("movie", "movies", "film", "films", "cinema", "watched", "theatre", "theater"),
    "book": ("book", "books", "novel", "novels", "read", "reading", "chapter"),
    "podcast": ("podcast", "podcasts", "episode", "episodes", "listened"),
    "video": ("video", "videos", "youtube", "lecture", "talk"),
    "series": ("series", "show", "shows", "season", "seasons", "episode"),
    "article": ("article", "articles", "essay", "essays", "blog"),
}

_MEDIA_PLURALS: dict[str, str] = {
    "movie": "unique movies",
    "book": "unique books",
    "podcast": "unique podcasts",
    "video": "unique videos",
    "series": "unique series",
    "article": "unique articles",
}

_GENERIC_COUNT_PATTERN = re.compile(
    r"^\s*how\s+many\s+(?:notes?|memories|entries)\b(?:\s+(?:did|have)\s+i\s+(?:sav(?:e|ed)|writ(?:e|ten)|creat(?:e|ed)))?",
    re.IGNORECASE,
)

_SUBJ_AUX = (
    r"(?:"
    r"(?:did|have|had|do|does|would|could)\s+(?:i|we|you)(?:\s+(?:ever|actually))?"
    r"|(?:i|we|you)(?:\s+(?:have|had|did|ever|actually)|'ve|'d)?"
    r")"
)

_MENTION_VERB = (
    r"(?:used?|using|wrote|write|written|mention(?:ed|s|ing)?|said|say|saying|"
    r"talk(?:ed|ing)?\s+about|spok(?:e|en)\s+about|speak(?:ing)?\s+about|refer(?:red|ring)?\s+to|"
    r"discuss(?:ed|ing)?|bring(?:ing)?\s+up|brought\s+up|noted|included?)"
)

_LITERAL_TERM_PATTERNS = (
    # "word 'happy'", "the phrase bad habit", "used the word happy in all my notes"
    re.compile(
        r"\b(?:used?|using|wrote|write|written|mention(?:ed|s|ing)?|said|say|contains?|had|have|occur(?:s|red)?|appear(?:s|ed)?|refer(?:red|ring)?\s+to)"
        r"\s+(?:the\s+)?(?:words?|phrases?|terms?|keywords?)\s+[\"']?([a-z0-9][a-z0-9\s'-]{0,48}?)[\"']?"
        r"(?=\s+(?:in|across|from|within|during|on|over|this|last|for)\b|[?.!]|$)",
        re.IGNORECASE,
    ),
    # "the word happy appear/occur/in my notes"
    re.compile(
        r"\b(?:the\s+)?(?:words?|phrases?|terms?|keywords?)\s+[\"']([a-z0-9][a-z0-9\s'-]{0,48}?)[\"']"
        r"|\b(?:the\s+)?(?:words?|phrases?|terms?|keywords?)\s+([a-z0-9][a-z0-9'-]{0,30})"
        r"(?=\s+(?:in|across|from|within|during|on|used|written|mentioned|appear(?:s|ed)?|occur(?:s|red)?|this|last)\b|[?.!]|$)",
        re.IGNORECASE,
    ),
    # "how many times i have mentioned god in my notes" / "how many times did I use happy" / "count times i wrote..."
    re.compile(
        rf"\b(?:how\s+(?:many\s+times|often)|(?:total\s+)?number\s+of\s+times|count(?:\s+(?:all|every))?(?:\s+times)?)\s+"
        rf"{_SUBJ_AUX}\s+{_MENTION_VERB}\s+"
        rf"(?:(?:the\s+)?(?:words?|phrases?|terms?|keywords?)\s+)?[\"']?([a-z0-9][a-z0-9\s'-]{{0,48}}?)[\"']?"
        rf"(?=\s+(?:in|across|from|within|during|on|over|this|last|for)\b|[?.!]|$)",
        re.IGNORECASE,
    ),
    # "how many times does god appear/occur in my notes?"
    re.compile(
        r"\b(?:how\s+(?:many\s+times|often)|(?:total\s+)?number\s+of\s+times)\s+"
        r"(?:does|did|has|is)?\s*[\"']?([a-z0-9][a-z0-9\s'-]{0,48}?)[\"']?\s+"
        r"(?:appear(?:ed|s)?|occur(?:s|red)?|show(?:n)?\s+up|come\s+up)\b",
        re.IGNORECASE,
    ),
    # "how many notes mention/contain/talk about god?"
    re.compile(
        r"\bhow\s+many\s+(?:notes?|memories|entries)\s+"
        r"(?:mention(?:ed|s)?|contains?|includ(?:e|es|ed)|us(?:e|es|ed)|talk(?:ed|s)?\s+about|discuss(?:ed|es)?|have|with)\s+"
        r"(?:the\s+)?(?:words?|phrases?|terms?|keywords?)?\s*[\"']?([a-z0-9][a-z0-9\s'-]{0,48}?)[\"']?"
        r"(?=\s+(?:in|across|from|within|during|on|over|this|last|for)\b|[?.!]|$)",
        re.IGNORECASE,
    ),
)

_MEDIA_SINGULAR_PLURAL = {syn for syns in _MEDIA_SYNONYMS.values() for syn in syns}


def extract_literal_term_query(query: str) -> str | None:
    """
    Detect explicit word/phrase occurrence counting questions such as
    'How many times i used the word happy in all my notes?' and return the clean target term.
    """
    q = " ".join((query or "").strip().split())
    if not q:
        return None
    if not re.search(
        r"\b(how many|count|times|often|word|words|phrase|phrases|term|terms|keyword|keywords|occur|occurrence|occurrences|contain|contains|mention|mentioned)\b",
        q,
        re.IGNORECASE,
    ):
        return None

    for pat in _LITERAL_TERM_PATTERNS:
        m = pat.search(q)
        if not m:
            continue
        candidate = next((g for g in m.groups() if g and g.strip()), "")
        candidate = re.sub(
            r"\s+(?:in|across|from|within)\s+(?:all\s+)?(?:of\s+)?(?:my\s+)?(?:notes?|memories|entries).*$",
            "",
            candidate.strip(" \"'?.!,:;"),
            flags=re.IGNORECASE,
        ).strip(" \"'?.!,:;")
        if '"' not in q and "'" not in q:
            candidate = re.sub(r"^(?:about|the|an|a)\s+", "", candidate, flags=re.IGNORECASE).strip()
        low = candidate.lower()
        if not low or len(low) < 2:
            continue
        # Don't steal category queries like "how many movies..." unless quotes or "word ..." were used
        has_quotes = '"' in q or "'" in q
        if (low in _STOPWORDS and not has_quotes) or (low in _MEDIA_SINGULAR_PLURAL and "word" not in q.lower() and "phrase" not in q.lower() and not has_quotes):
            continue
        return candidate
    return None


def _count_term_occurrences(raw_text: str, term: str) -> tuple[int, list[str]]:
    text_val = raw_text or ""
    if not text_val or not term:
        return 0, []
    pattern = re.compile(rf"(?<!\w){re.escape(term)}(?!\w)", re.IGNORECASE)
    matches = list(pattern.finditer(text_val))
    if not matches:
        return 0, []
    snippets: list[str] = []
    for m in matches[:3]:
        start = max(0, m.start() - 48)
        end = min(len(text_val), m.end() + 48)
        snippet = " ".join(text_val[start:end].split())
        if start > 0:
            snippet = "..." + snippet
        if end < len(text_val):
            snippet = snippet + "..."
        snippets.append(snippet)
    return len(matches), snippets


def classify_recall_intent(query: str, explicit_mode: str = "auto") -> str:
    mode = (explicit_mode or "auto").strip().lower()
    if mode in ("focused", "analytics", "deep"):
        return mode

    q = " ".join((query or "").lower().split())
    analytics_patterns = (
        r"\bhow many\b",
        r"\bhow often\b",
        r"\btotal number\b",
        r"\bnumber of\b",
        r"\bcount\b(?:\s+(?:all|the|my|unique|distinct))?",
        r"\blist all\b",
        r"\bevery\s+\w+\s+(?:i(?:'ve| have)?\s+)?(?:watched|read|listened|saved|written|quoted)\b",
        r"\bwhich\s+(?:author|authors|source|sources|topic|topics|movie|movies|book|books|podcast|podcasts)\s+(?:did i|most|have i)\b",
    )
    if any(re.search(pat, q) for pat in analytics_patterns):
        return "analytics"

    deep_patterns = (
        r"\bsummarize all\b",
        r"\bacross all(?:\s+my)?\s+notes\b",
        r"\boverall opinion\b",
        r"\bevolved\b|\bevolution of\b|\bover time\b",
        r"\beverything i(?:'ve| have)?\s+(?:written|saved|noted)\b",
        r"\ball my thoughts on\b",
        r"\bpatterns? across\b|\bpatterns? in my\b",
    )
    if any(re.search(pat, q) for pat in deep_patterns):
        return "deep"

    return "focused"


def extract_media_and_keywords(query: str) -> tuple[str | None, list[str], bool]:
    q_low = (query or "").lower()
    words = re.findall(r"[a-z0-9'-]+", q_low)
    target_media: str | None = None
    for media_key, syns in _MEDIA_SYNONYMS.items():
        if any(w in syns for w in words):
            target_media = media_key
            break

    keywords = [w for w in words if len(w) >= 3 and w not in _STOPWORDS]
    if target_media:
        for syn in _MEDIA_SYNONYMS[target_media]:
            if syn not in keywords:
                keywords.append(syn)

    wants_watchlist = bool(re.search(r"\b(watchlist|want to watch|to watch|to read|plan to)\b", q_low))
    return target_media, keywords[:12], wants_watchlist


def rerank_candidates(
    query: str,
    candidates: list[tuple[Note, float, dict[str, Any]]],
    *,
    limit: int,
) -> list[tuple[Note, float, dict[str, Any]]]:
    """
    Second-stage local feature reranker scoring RRF candidates (typically top-25 -> top-6/K)
    using normalized RRF, dense vector cosine, FTS BM25, trigram similarity, and query-term/phrase coverage.
    """
    if not candidates:
        return []

    max_rrf = max(sc for _, sc, _ in candidates) or 1.0
    q_low = " ".join((query or "").lower().split())
    q_terms = [t for t in re.findall(r"[a-z0-9]+", q_low) if len(t) >= 3 and t not in _STOPWORDS]
    bigrams = [f"{q_terms[i]} {q_terms[i + 1]}" for i in range(max(0, len(q_terms) - 1))]

    rescored: list[tuple[Note, float, dict[str, Any]]] = []
    for note, rrf_score, sig in candidates:
        rrf_norm = min(1.0, float(rrf_score) / max_rrf) if max_rrf > 0 else 0.0
        vec_score = min(1.0, max(0.0, float(sig.get("vector", 0.0))))
        fts_score = min(1.0, max(0.0, float(sig.get("fts", 0.0)) * 2.5))
        trigram_score = min(1.0, max(0.0, float(sig.get("trigram", 0.0))))

        haystack = " ".join(
            [
                note.title or "",
                note.author_or_speaker or "",
                note.source_title or "",
                " ".join(note.topics or []),
                note.raw_text or "",
            ]
        ).lower()

        if q_terms:
            hits = sum(1 for t in q_terms if t in haystack)
            term_cov = hits / float(len(q_terms))
        else:
            term_cov = 0.0

        bigram_bonus = 0.1 if bigrams and any(bg in haystack for bg in bigrams) else 0.0
        pin_bonus = 0.05 if note.is_pinned else 0.0

        rerank_val = round(
            0.32 * rrf_norm
            + 0.28 * vec_score
            + 0.16 * fts_score
            + 0.12 * trigram_score
            + 0.12 * term_cov
            + bigram_bonus
            + pin_bonus,
            4,
        )
        enriched_sig = {
            **sig,
            "rrf": round(float(rrf_score), 4),
            "rerank": rerank_val,
        }
        rescored.append((note, rerank_val, enriched_sig))

    rescored.sort(key=lambda item: item[1], reverse=True)
    return rescored[:limit]


def gather_uncapped_analytics_notes(
    db: Session,
    user: User,
    query: str,
    base_filters: list[Any],
    *,
    gem: GeminiProvider,
    settings: Settings,
    max_notes: int = 500,
) -> tuple[list[Note], dict[uuid.UUID, dict[str, Any]], str | None, bool]:
    """
    Gather all non-deleted notes in scope/time_window matching the analytics target without Top-6 truncation.
    """
    literal_term = extract_literal_term_query(query)
    target_media, keywords, wants_watchlist = extract_media_and_keywords(query)
    is_generic_note_count = (
        bool(_GENERIC_COUNT_PATTERN.search(query)) and not target_media and not literal_term
    )

    all_in_window = list(
        db.execute(
            select(Note)
            .where(*base_filters)
            .order_by(Note.created_at.desc())
            .limit(max_notes)
        ).scalars().all()
    )

    if literal_term:
        matched_lit: list[Note] = []
        sigs_lit: dict[uuid.UUID, dict[str, Any]] = {}
        for note in all_in_window:
            occ_count, _ = _count_term_occurrences(note.raw_text or "", literal_term)
            if occ_count > 0:
                matched_lit.append(note)
                sigs_lit[note.id] = {"exact_matches": occ_count}
        return matched_lit, sigs_lit, None, False

    if is_generic_note_count:
        sigs = {n.id: {"sql_window": 1.0} for n in all_in_window}
        return all_in_window, sigs, None, wants_watchlist

    # Optional vector similarity lookup across all chunks in scope
    vec_scores: dict[uuid.UUID, float] = {}
    if all_in_window:
        try:
            check_and_consume_ai_call(db, user, calls=1, settings=settings)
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
                .limit(max_notes)
            ).fetchall()
            vec_threshold = 0.44 if not q_model.startswith("local-ngram-") else 0.16
            for nid, min_dist in vec_rows:
                sim = max(0.0, 1.0 - float(min_dist or 1.0))
                if sim >= vec_threshold:
                    vec_scores[nid] = round(sim, 4)
        except GeminiUnavailableError:
            db.rollback()

    matched: list[Note] = []
    sigs: dict[uuid.UUID, dict[str, Any]] = {}
    for note in all_in_window:
        sig: dict[str, Any] = {}
        c_type = canonical_source_type(note.source_type)
        if target_media and c_type == target_media:
            sig["source_type_match"] = 1.0

        blob = " ".join(
            [
                note.raw_text or "",
                note.title or "",
                note.source_title or "",
                note.author_or_speaker or "",
                " ".join(note.topics or []),
                " ".join(note.tags or []),
            ]
        ).lower()
        kw_hits = [kw for kw in keywords if re.search(rf"\b{re.escape(kw)}\b", blob)]
        if kw_hits:
            sig["keyword_hits"] = len(kw_hits)

        if note.id in vec_scores:
            sig["vector"] = vec_scores[note.id]

        if sig:
            matched.append(note)
            sigs[note.id] = sig

    return matched, sigs, target_media, wants_watchlist


def _heuristic_verdict(
    note: Note,
    *,
    target_media: str | None,
    sig: dict[str, Any] | None = None,
) -> AnalyticsItemVerdict:
    raw_low = (note.raw_text or "").lower()
    is_planned = any(
        phrase in raw_low
        for phrase in ("want to watch", "to-watch", "watchlist", "plan to watch", "need to watch", "want to read", "to-read")
    )
    status = "planned_or_watchlist" if is_planned else ("quote" if note.note_type == "quote" else "watched_or_completed")
    title = (note.source_title or "").strip() or None
    c_type = canonical_source_type(note.source_type)
    matches = bool(
        not target_media
        or c_type == target_media
        or any(s in raw_low for s in _MEDIA_SYNONYMS[target_media])
        or float((sig or {}).get("vector", 0.0)) >= 0.44
    )
    return AnalyticsItemVerdict(
        note_id=str(note.id),
        matches_query=matches,
        item_title=title,
        activity_status=status,
        reason="Matched from stored note metadata and content.",
    )


def verify_and_aggregate_analytics(
    db: Session,
    user: User,
    query: str,
    notes: list[Note],
    sigs: dict[uuid.UUID, dict[str, Any]],
    *,
    target_media: str | None,
    wants_watchlist: bool,
    gem: GeminiProvider,
    settings: Settings,
    format_dt: Callable[[Any, str], str | None],
    emit: Callable[..., None],
) -> tuple[list[tuple[Note, AnalyticsItemVerdict]], dict[str, Any]]:
    """
    Verify candidate notes in batches and aggregate deterministic SQL/entity counts:
    separates unique item titles from total note count and planned/watchlist notes.
    """
    verdicts_by_id: dict[uuid.UUID, AnalyticsItemVerdict] = {}
    ambiguous_notes: list[Note] = []

    literal_term = extract_literal_term_query(query)
    is_generic_note_count = bool(_GENERIC_COUNT_PATTERN.search(query)) and not target_media and not literal_term

    if literal_term:
        confirmed_lit: list[tuple[Note, AnalyticsItemVerdict]] = []
        note_entries: list[dict[str, Any]] = []
        total_occurrences = 0
        for note in notes:
            occ_count, snippets = _count_term_occurrences(note.raw_text or "", literal_term)
            if occ_count <= 0:
                continue
            total_occurrences += occ_count
            note_title = (note.title or note.raw_text[:48]).strip()
            snippet_str = " | ".join(snippets[:2])
            verdict = AnalyticsItemVerdict(
                note_id=str(note.id),
                matches_query=True,
                item_title=note_title,
                activity_status="watched_or_completed",
                reason=f"Used '{literal_term}' {occ_count} time(s): {snippet_str}",
            )
            confirmed_lit.append((note, verdict))
            note_entries.append(
                {
                    "title": note_title,
                    "note_count": occ_count,
                    "note_ids": [str(note.id)],
                    "snippets": snippets,
                }
            )
        note_entries.sort(key=lambda it: it["note_count"], reverse=True)
        return confirmed_lit, {
            "route": "analytics",
            "literal_term": literal_term,
            "total_matching_notes": len(confirmed_lit),
            "unique_items_count": total_occurrences,
            "untitled_count": 0,
            "excluded_watchlist_count": 0,
            "metric_label": f'occurrences of "{literal_term}"',
            "unique_items": note_entries,
        }

    for note in notes:
        sig = sigs.get(note.id, {})
        c_type = canonical_source_type(note.source_type)
        raw_low = (note.raw_text or "").lower()
        is_planned = any(
            phrase in raw_low
            for phrase in ("want to watch", "watchlist", "plan to watch", "need to watch", "want to read")
        )
        if is_generic_note_count:
            verdicts_by_id[note.id] = AnalyticsItemVerdict(
                note_id=str(note.id),
                matches_query=True,
                item_title=(note.title or note.source_title or "").strip() or None,
                activity_status="watched_or_completed",
                reason="Counted saved memory within the requested scope.",
            )
        elif target_media and c_type == target_media and not is_planned:
            verdicts_by_id[note.id] = AnalyticsItemVerdict(
                note_id=str(note.id),
                matches_query=True,
                item_title=(note.source_title or "").strip() or None,
                activity_status="watched_or_completed",
                reason=f"Extracted metadata explicitly marks source_type='{target_media}'.",
            )
        else:
            ambiguous_notes.append(note)

    # Batch-verify ambiguous / legacy / untagged notes with Gemma 4 (15 notes/batch)
    batch_size = 15
    total_batches = (len(ambiguous_notes) + batch_size - 1) // batch_size
    if ambiguous_notes:
        emit(
            "Synthesizing answer",
            "in_progress",
            f"Verifying {len(ambiguous_notes)} candidate note(s) across {total_batches} analytics batch(es)...",
            trace_line=f"[analytics] Batch-verifying {len(ambiguous_notes)} untagged/semantic candidates ({total_batches} batch(es))",
        )
    for b_idx in range(total_batches):
        batch = ambiguous_notes[b_idx * batch_size : (b_idx + 1) * batch_size]
        payload = [
            {
                "id": str(n.id),
                "title": n.title,
                "source_type": n.source_type,
                "source_title": n.source_title,
                "author_or_speaker": n.author_or_speaker,
                "topics": n.topics or [],
                "raw_text": n.raw_text,
                "saved_at": format_dt(n.created_at, user.timezone),
            }
            for n in batch
        ]
        try:
            check_and_consume_ai_call(db, user, calls=1, settings=settings)
            batch_res = gem.verify_analytics_batch(query, payload)
            db.commit()
            returned: dict[str, AnalyticsItemVerdict] = {}
            for v in batch_res.items:
                raw_nid = str(v.note_id).strip().lstrip(":=").strip()
                uuid_match = re.search(
                    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
                    raw_nid,
                    re.IGNORECASE,
                )
                norm_nid = uuid_match.group(0).lower() if uuid_match else raw_nid.lower()
                returned[norm_nid] = v
            for idx_in_batch, n in enumerate(batch):
                fallback_verdict = batch_res.items[idx_in_batch] if len(batch_res.items) == len(batch) and str(n.id).lower() not in returned else None
                verdicts_by_id[n.id] = returned.get(str(n.id).lower()) or fallback_verdict or _heuristic_verdict(n, target_media=target_media)
        except GeminiUnavailableError:
            db.rollback()
            for n in batch:
                verdicts_by_id[n.id] = _heuristic_verdict(n, target_media=target_media)
        emit(
            "Synthesizing answer",
            "in_progress",
            f"Verified analytics batch {b_idx + 1}/{total_batches} ({min((b_idx + 1) * batch_size, len(ambiguous_notes))}/{len(ambiguous_notes)} notes)...",
            trace_line=f"[analytics] Batch {b_idx + 1}/{total_batches} classified cleanly",
        )

    confirmed: list[tuple[Note, AnalyticsItemVerdict]] = []
    watchlist_excluded: list[tuple[Note, AnalyticsItemVerdict]] = []
    unique_items: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
    untitled_count = 0

    for note in notes:
        verdict = verdicts_by_id.get(note.id) or _heuristic_verdict(note, target_media=target_media)
        if verdict.activity_status == "planned_or_watchlist" and not wants_watchlist:
            if verdict.matches_query or verdict.item_title or (target_media and canonical_source_type(note.source_type) == target_media):
                watchlist_excluded.append((note, verdict))
            continue
        if not verdict.matches_query:
            continue

        confirmed.append((note, verdict))
        detected_url = note.source_url or extract_first_url(note.raw_text)
        cand_verdict_title = (verdict.item_title or "").strip()
        if cand_verdict_title and is_http_url(cand_verdict_title):
            if not detected_url:
                detected_url = cand_verdict_title
            cand_verdict_title = ""
        cand_source_title = (note.source_title or "").strip()
        if cand_source_title and is_http_url(cand_source_title):
            if not detected_url:
                detected_url = cand_source_title
            cand_source_title = ""

        raw_item_title = cand_verdict_title or cand_source_title
        if is_generic_note_count or not raw_item_title:
            raw_item_title = (note.title or note.raw_text[:48]).strip()
        if raw_item_title:
            norm_key = " ".join(raw_item_title.lower().split())
            if norm_key not in unique_items:
                unique_items[norm_key] = {
                    "title": raw_item_title,
                    "note_count": 0,
                    "note_ids": [],
                    "author_or_speaker": note.author_or_speaker,
                    "source_title": cand_source_title or None,
                    "source_url": detected_url,
                    "note_type": note.note_type or "thought",
                    "summary": (note.summary or note.raw_text[:180]).strip(),
                    "saved_at": format_dt(note.created_at, user.timezone),
                    "topics": list(note.topics or [])[:4],
                    "importance": note.importance,
                }
            else:
                if not unique_items[norm_key].get("source_url") and detected_url:
                    unique_items[norm_key]["source_url"] = detected_url
                if not unique_items[norm_key].get("author_or_speaker") and note.author_or_speaker:
                    unique_items[norm_key]["author_or_speaker"] = note.author_or_speaker
                if not unique_items[norm_key].get("source_title") and cand_source_title:
                    unique_items[norm_key]["source_title"] = cand_source_title
            unique_items[norm_key]["note_count"] += 1
            unique_items[norm_key]["note_ids"].append(str(note.id))
        else:
            untitled_count += 1

    metric_label = _MEDIA_PLURALS.get(target_media or "", "unique items" if not is_generic_note_count else "notes")
    analytics_payload: dict[str, Any] = {
        "route": "analytics",
        "total_matching_notes": len(confirmed),
        "unique_items_count": len(unique_items) if not is_generic_note_count else len(confirmed),
        "untitled_count": untitled_count if not is_generic_note_count else 0,
        "excluded_watchlist_count": len(watchlist_excluded),
        "metric_label": metric_label,
        "unique_items": list(unique_items.values()),
    }
    return confirmed, analytics_payload
