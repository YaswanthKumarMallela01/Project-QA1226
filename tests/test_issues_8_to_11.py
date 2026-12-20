from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.main import create_app
from app.models import Note, User
from app.services.enrichment import enrich_note, run_enrichment_background
from app.services.gemini_client import (
    NoteExtractionSchema,
    _persona_prompts,
    sanitize_extraction,
    set_gemini_provider_override,
)
from app.services.map import build_memory_map
from app.services.notes import create_note_raw, edit_note_details
from app.services.persona import (
    _ensure_owner_name_included,
    _extract_media_highlights,
    _pack_notes_for_full_synthesis,
    persona_bus,
    update_user_persona,
)
from app.services.retrieval import answer_recall_query
from app.services.security import hash_password
from tests.test_capture_recall_edit_digest import FakeGeminiProvider


PODCAST_TEXT = (
    "Oh, what a wonderful day yesterday. I listened to Raj Shamani podcast on Spotify, "
    "This is the video link https://www.youtube.com/watch?v=Z5QqBvkm9fw . "
    "He brings a guest, whose name is Gaurav Gill, a criminal Psychologist as far as I know. "
    "He shared insights on relationships and childhood behavior."
)


def test_podcast_guest_source_url_extraction_and_backfill(db_session):
    # Case 1: LLM misses author/source/type and dumps the raw URL into source_title
    raw_llm = NoteExtractionSchema(
        title="Psychology Insights on Relationships and Behavior",
        summary="Insights from a criminal psychology podcast.",
        note_type="thought",
        author_or_speaker=None,
        source_title="https://www.youtube.com/watch?v=Z5QqBvkm9fw",
        source_type=None,
        source_url=None,
        topics=["psychology", "relationships"],
        tags=["podcast"],
        importance=4,
        importance_reason="Deep relationship advice.",
    )
    cleaned = sanitize_extraction(raw_llm, raw_text=PODCAST_TEXT)
    assert cleaned.source_url == "https://www.youtube.com/watch?v=Z5QqBvkm9fw"
    assert cleaned.source_title == "Raj Shamani Podcast"
    assert cleaned.author_or_speaker == "Gaurav Gill"
    assert cleaned.source_type == "podcast"
    assert cleaned.note_type == "podcast-note"

    # Case 2: edit_note_details persists manual source_url and protects override
    user = User(
        email="links@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Yaswanth",
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    note = create_note_raw(db_session, user, PODCAST_TEXT)
    note = edit_note_details(
        db_session,
        user,
        note.id,
        expected_version=note.version,
        updates={
            "source_title": "Raj Shamani Podcast",
            "source_url": "https://www.youtube.com/watch?v=Z5QqBvkm9fw",
            "author_or_speaker": "Gaurav Gill",
            "source_type": "podcast",
        },
    )
    assert note.source_url == "https://www.youtube.com/watch?v=Z5QqBvkm9fw"
    assert "source_url" in note.manual_overrides


def test_persona_manual_approve_skip_and_first_person_prompt(db_session):
    sys_prompt, _ = _persona_prompts(
        owner_name="Yaswanth",
        existing_about_me="",
        notes=[
            {
                "saved_at": "2026-12-20",
                "note_type": "thought",
                "author_or_speaker": "Yaswanth",
                "source_title": "",
                "is_owner_authored": True,
                "title": "Evening reflection",
                "raw_text": "I enjoy slow walks and calm coding nights.",
            }
        ],
        mode="initial",
    )
    assert "FIRST-PERSON" in sys_prompt
    assert "NEVER write in third person" in sys_prompt
    assert "cinematic" not in sys_prompt.lower()
    assert "VERY SIMPLE" in sys_prompt
    assert "Yaswanth" in sys_prompt
    assert "DO NOT start every sentence with 'I'" in sys_prompt
    assert "260 to 440 words" in sys_prompt
    assert "Read EVERY single supplied note" in sys_prompt

    # Media highlights section appears explicitly when podcasts/movies/external notes exist
    media_sys, media_user = _persona_prompts(
        owner_name="Yaswanth",
        existing_about_me="",
        notes=[
            {
                "saved_at": "2026-12-16",
                "note_type": "podcast-note",
                "source_type": "podcast",
                "author_or_speaker": "Raj Shamani",
                "source_title": "Raj Shamani Podcast",
                "is_owner_authored": False,
                "title": "Psychology Insights",
                "summary": "Podcast about psychology.",
                "raw_text": "I really loved this podcast episode.",
            }
        ],
        mode="initial",
        media_highlights=['podcast: "Raj Shamani Podcast" — note "Psychology Insights" — by/with Raj Shamani'],
    )
    assert "MEDIA & LEARNING HABITS" in media_sys
    assert "Raj Shamani Podcast" in media_user

    # Deterministic name safeguard: prepends if omitted, leaves intact if already present
    assert _ensure_owner_name_included("Lately my focus is calm coding.", "Yaswanth Kumar Mallela") == (
        "My name is Yaswanth Kumar Mallela.\n\nLately my focus is calm coding."
    )
    assert _ensure_owner_name_included("Hi, I'm Yaswanth and I enjoy coding.", "Yaswanth Kumar Mallela") == (
        "Hi, I'm Yaswanth and I enjoy coding."
    )

    user = User(
        email="approve@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Yaswanth",
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    gem = FakeGeminiProvider(fail=False)
    set_gemini_provider_override(gem)
    try:
        # Enriching via run_enrichment_background must NOT auto-update About Me
        n_keep = create_note_raw(db_session, user, "I value deep focus and quiet curiosity.")
        n_skip = create_note_raw(db_session, user, "I want to skip this random errand reminder.")
        run_enrichment_background(n_keep.id)
        run_enrichment_background(n_skip.id)
        db_session.expire_all()
        user_fresh = db_session.execute(select(User).where(User.id == user.id)).scalar_one()
        assert (user_fresh.about_me or "") == ""

        app = create_app()
        with TestClient(app) as client:
            r_login = client.post(
                "/api/auth/login",
                json={"email": "approve@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}

            pend = client.get("/api/profile/persona/pending")
            assert pend.status_code == 200
            assert pend.json()["count"] == 2

            # Skip one note -> stays excluded even during rebuild
            r_skip = client.post(f"/api/profile/persona/notes/{n_skip.id}/skip", headers=csrf)
            assert r_skip.status_code == 200
            assert r_skip.json()["persona_status"] == "skipped"

            # Approve the other -> marks approved and runs synthesis
            r_app = client.post(f"/api/profile/persona/notes/{n_keep.id}/approve", headers=csrf)
            assert r_app.status_code == 202
            assert r_app.json()["persona_status"] == "approved"
            persona_bus.wait_all(timeout=5.0)

            pend_after = client.get("/api/profile/persona/pending")
            assert pend_after.json()["count"] == 0

        # Confirm skipped note stays excluded during full rebuild
        db_session.expire_all()
        update_user_persona(db_session, user.id, rebuild_all=True, provider=gem, emit_progress=False)
        included_ids = {item["id"] for item in (gem.last_persona_notes or [])}
        assert str(n_keep.id) in included_ids
        assert str(n_skip.id) not in included_ids

        # Confirm batch approve-all merges ALL pending notes into existing About Me without dropping any
        n_b1 = create_note_raw(db_session, user, "I love studying history every evening.")
        n_b2 = create_note_raw(db_session, user, "Writing helps me understand my anger calmly.")
        n_b1.enrichment_status = "completed"
        n_b2.enrichment_status = "completed"
        n_b1.persona_status = "pending"
        n_b2.persona_status = "pending"
        db_session.commit()

        with TestClient(app) as client:
            r_login = client.post(
                "/api/auth/login",
                json={"email": "approve@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}
            r_all = client.post("/api/profile/persona/approve-all", headers=csrf)
            assert r_all.status_code == 202
            assert r_all.json()["approved_count"] == 2
            persona_bus.wait_all(timeout=5.0)
            batch_ids = {item["id"] for item in (gem.last_persona_notes or [])}
            assert str(n_b1.id) in batch_ids
            assert str(n_b2.id) in batch_ids
            assert client.get("/api/profile/persona/pending").json()["count"] == 0

        # Confirm packing never drops newer long notes (like a recent podcast) when total text > char budget
        long_self = create_note_raw(db_session, user, "Old long journal entry. " * 250, manual_details={"title": "Old Long Thought"})
        long_podcast = create_note_raw(
            db_session,
            user,
            "Exciting podcast episode takeaways! " * 220,
            manual_details={
                "title": "Favorite Podcast Episode",
                "author_or_speaker": "Raj Shamani",
                "source_type": "podcast",
                "note_type": "podcast-note",
            },
        )
        all_desc = [long_podcast, long_self]
        packed = _pack_notes_for_full_synthesis(all_desc, "Yaswanth", "UTC", total_char_budget=1800)
        packed_ids = {p["id"] for p in packed}
        assert str(long_self.id) in packed_ids
        assert str(long_podcast.id) in packed_ids
        highlights = _extract_media_highlights(all_desc, "Yaswanth")
        assert any("Raj Shamani" in h for h in highlights)
    finally:
        set_gemini_provider_override(None)


def test_memory_map_author_groups_and_recall_rich_analytics(db_session):
    user = User(
        email="richmap@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Yaswanth",
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    gem = FakeGeminiProvider(fail=False)
    n_pod = create_note_raw(
        db_session,
        user,
        PODCAST_TEXT,
        manual_details={
            "title": "Psychology Insights on Relationships and Behavior",
            "author_or_speaker": "Gaurav Gill",
            "source_title": "https://www.youtube.com/watch?v=Z5QqBvkm9fw",
            "source_type": "podcast",
            "note_type": "podcast-note",
            "topics": ["psychology", "relationships"],
        },
    )
    n_self = create_note_raw(
        db_session,
        user,
        "Quiet morning walk reflection without music.",
        manual_details={
            "title": "Morning Walk",
            "note_type": "thought",
        },
    )
    enrich_note(db_session, n_pod.id, provider=gem)
    enrich_note(db_session, n_self.id, provider=gem)

    # Issue #10: author_groups divides memories by author cleanly, named authors first
    mp = build_memory_map(db_session, user)
    groups = mp["author_groups"]
    assert len(groups) == 2
    assert groups[0]["author"] == "Gaurav Gill"
    assert groups[0]["note_count"] == 1
    assert groups[0]["notes"][0]["source_url"] == "https://www.youtube.com/watch?v=Z5QqBvkm9fw"
    assert groups[1]["is_unattributed"] is True
    assert groups[1]["author"] == "Unattributed / Self"

    # Issue #11: Recall SQL Analytics never shows raw URL as title, fixes grammar, and enriches item metadata
    res = answer_recall_query(db_session, user, "How many podcasts did I listen to?", provider=gem)
    assert res["route"] == "analytics"
    assert res["status"] == "matched"
    assert "1 matching note" in res["message"]
    assert "1 distinct titled podcast**" in res["message"]
    assert "distinct titled podcasts" not in res["message"]

    item = res["analytics"]["unique_items"][0]
    assert not item["title"].startswith("http")
    assert item["title"] == "Psychology Insights on Relationships and Behavior"
    assert item["source_url"] == "https://www.youtube.com/watch?v=Z5QqBvkm9fw"
    assert item["author_or_speaker"] == "Gaurav Gill"
    assert item["summary"]
    assert item["saved_at"]
    assert "psychology" in item["topics"]
    assert res["matches"][0]["source_url"] == "https://www.youtube.com/watch?v=Z5QqBvkm9fw"
