from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import DigestLog, Entity, Note, NoteEntity, PersonaRevision, User
from app.services.backup import create_and_verify_backup
from app.services.digest import run_digest_tick
from app.services.enrichment import enrich_note, retry_pending_enrichments
from app.services.gemini_client import (
    DigestInsightSchema,
    GeminiProvider,
    GeminiUnavailableError,
    NoteExtractionSchema,
    PersonaSynthesisSchema,
    RecallAnswerSchema,
    RecallCitationPlan,
    StarterDigestSchema,
    sanitize_extraction,
    set_gemini_provider_override,
)
from app.services.notes import (
    NoteServiceError,
    create_note_raw,
    edit_note_details,
    edit_note_text,
    list_note_revisions,
    permanent_delete_note,
    purge_expired_trash,
    restore_note_revision,
    restore_trashed_note,
    soft_delete_note,
)
from app.services.persona import update_user_persona
from app.services.retrieval import answer_recall_query, parse_time_filter
from app.services.security import hash_password, sign_unsubscribe_token


class FakeGeminiProvider(GeminiProvider):
    def __init__(self, *, fail: bool = False):
        self.fail = fail
        self.last_recall_persona: str | None = None
        self.last_persona_notes: list[dict] | None = None

    def _vec_for_text(self, text: str) -> list[float]:
        # Deterministic 768-dim normalized bag-of-trigrams vector for realistic local semantic matching
        dim = 768
        vec = [0.0] * dim
        low = text.lower()
        for i in range(max(1, len(low) - 2)):
            tri = low[i : i + 3]
            idx = int(hashlib.md5(tri.encode("utf-8")).hexdigest()[:8], 16) % dim
            vec[idx] += 1.0
        norm = sum(x * x for x in vec) ** 0.5
        return [x / norm for x in vec] if norm > 0 else vec

    def embed_text(self, text: str, task_type: str = "RETRIEVAL_DOCUMENT") -> tuple[list[float], str, int]:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        v = self._vec_for_text(text)
        return v, "gemini-embedding-2", len(v)

    def extract_note_metadata(self, raw_text: str) -> NoteExtractionSchema:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        low = raw_text.lower()
        author = "James Clear" if "james clear" in low else None
        source = "Atomic Habits" if "atomic habits" in low else None
        source_type = "book" if source else None
        return sanitize_extraction(
            NoteExtractionSchema(
                title="Note title",
                summary=raw_text[:100],
                note_type="quote" if "quote" in low or author else "thought",
                author_or_speaker=author,
                source_title=source,
                source_type=source_type,
                topics=["habits", "systems"] if "systems" in low else ["reflection"],
                tags=["test"],
                importance=4,
                importance_reason="Clear actionable insight.",
            )
        )

    def answer_recall(
        self,
        query: str,
        candidates: list[dict[str, str | None]],
        *,
        allow_general_knowledge: bool = False,
        user_about_me: str | None = None,
        user_name: str | None = None,
    ) -> RecallAnswerSchema:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        self.last_recall_persona = user_about_me
        if not candidates:
            return RecallAnswerSchema(found_strong_match=False, answer_overview="No candidates.")
        first = candidates[0]
        return RecallAnswerSchema(
            found_strong_match=True,
            answer_overview="Found a matching note in your memory.",
            citations=[
                RecallCitationPlan(
                    note_id=str(first["id"]),
                    confidence="high",
                    confidence_reason="Matches key words and phrase structure.",
                    short_summary=str(first["raw_text"])[:100],
                )
            ],
            general_knowledge_addition="Optional context" if allow_general_knowledge else None,
        )

    def synthesize_persona(
        self,
        *,
        owner_name: str,
        existing_about_me: str,
        notes: list[dict],
        mode: str = "incremental",
        media_highlights: list[str] | None = None,
    ) -> PersonaSynthesisSchema:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        self.last_persona_notes = notes
        self.last_media_highlights = list(media_highlights or [])
        latest_snip = (notes[-1]["raw_text"] if notes else "").strip()[:90]
        label = owner_name or "This writer"
        if mode == "incremental" and existing_about_me.strip():
            return PersonaSynthesisSchema(
                about_me=f"{existing_about_me.strip()}\n\nEvolving reflection: {latest_snip}",
                evolution_summary="Merged newly captured reflection into baseline About Me.",
            )
        return PersonaSynthesisSchema(
            about_me=f"{label} is a reflective thinker building habits through saved notes.\n\nCore highlight: {latest_snip}",
            evolution_summary=f"Synthesized initial portrait across {len(notes)} saved note(s).",
        )

    def generate_digest_insights(
        self,
        primary_note: dict[str, str | None],
        secondary_note: dict[str, str | None] | None,
    ) -> DigestInsightSchema:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        return DigestInsightSchema(
            connection_sentence="Both notes circle back to building durable daily systems." if secondary_note else None,
            question_for_today="Which part of this idea feels most relevant right now?",
        )

    def generate_starter_digest_thought(self) -> StarterDigestSchema:
        if self.fail:
            raise GeminiUnavailableError("Simulated Gemini outage")
        return StarterDigestSchema(thought_for_today="Notice one quiet insight worth saving today.")


def _create_user(db_session, *, email: str = "u@qa1226.test", tz: str = "Asia/Kolkata") -> User:
    u = User(
        email=email,
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Tester",
        timezone=tz,
    )
    db_session.add(u)
    db_session.commit()
    return u


def test_save_first_during_gemini_outage_and_retry(db_session):
    user = _create_user(db_session)
    failing_gem = FakeGeminiProvider(fail=True)
    set_gemini_provider_override(failing_gem)

    raw = "You do not rise to the level of your goals. You fall to the level of your systems."
    note = create_note_raw(db_session, user, raw)
    enriched = enrich_note(db_session, note.id, provider=failing_gem)
    assert enriched.raw_text == raw
    assert enriched.enrichment_status == "pending"

    # Now Gemini recovers and retry_pending_enrichments processes it
    healthy_gem = FakeGeminiProvider(fail=False)
    set_gemini_provider_override(healthy_gem)
    enriched.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=5)
    db_session.commit()

    processed = retry_pending_enrichments(limit=10)
    assert processed == 1
    db_session.expire_all()
    updated = db_session.execute(select(Note).where(Note.id == note.id)).scalar_one()
    assert updated.enrichment_status == "completed"


def test_extraction_null_handling_and_manual_override_protection(db_session):
    user = _create_user(db_session)
    gem = FakeGeminiProvider(fail=False)

    # Note with no author/source mentioned -> must stay None (never guessed)
    note = create_note_raw(db_session, user, "Walked for 20 minutes and noticed my mind felt clearer.")
    enrich_note(db_session, note.id, provider=gem)
    db_session.refresh(note)
    assert note.author_or_speaker is None
    assert note.source_title is None

    # User manually sets author_or_speaker; re-extraction must NEVER overwrite manual override
    note = edit_note_details(
        db_session,
        user,
        note.id,
        expected_version=note.version,
        updates={"author_or_speaker": "Personal Journal", "topics": ["walking"]},
    )
    assert "author_or_speaker" in note.manual_overrides
    assert "topics" in note.manual_overrides

    enrich_note(db_session, note.id, provider=gem)
    db_session.refresh(note)
    assert note.author_or_speaker == "Personal Journal"
    assert note.topics == ["walking"]


def test_chunking_long_note(db_session):
    user = _create_user(db_session)
    long_text = ("This is a long thoughtful paragraph about software resilience and calm habits. " * 45).strip()
    assert len(long_text) > 2500
    note = create_note_raw(db_session, user, long_text)
    assert len(note.chunks) >= 2


def test_hybrid_retrieval_fuzzy_misspelled_and_time_filter_and_empty(db_session):
    user = _create_user(db_session, tz="Asia/Kolkata")
    gem = FakeGeminiProvider(fail=False)

    # Empty memory behavior
    empty_res = answer_recall_query(db_session, user, "anything there?", provider=gem)
    assert empty_res["status"] == "not_found"
    assert "couldn't find this in your memory" in empty_res["message"].lower()

    # Seed note with quote & timestamp on a Tuesday in October 2026
    oct_tuesday = datetime(2026, 10, 20, 4, 0, tzinfo=timezone.utc)
    n1 = create_note_raw(
        db_session,
        user,
        "From James Clear's Atomic Habits: You do not rise to the level of your goals. You fall to the level of your systems.",
        created_at=oct_tuesday,
    )
    enrich_note(db_session, n1.id, provider=gem)

    n2 = create_note_raw(
        db_session,
        user,
        "Morning tea thoughts in November about reading slowly.",
        created_at=datetime(2026, 11, 15, 4, 0, tzinfo=timezone.utc),
    )
    enrich_note(db_session, n2.id, provider=gem)

    # Misspelled / half-remembered quote query
    fuzzy_res = answer_recall_query(
        db_session,
        user,
        "rize to the levl of your gools systms",
        allow_general_knowledge=False,
        provider=gem,
    )
    assert fuzzy_res["status"] == "matched"
    assert any(m["note_id"] == str(n1.id) for m in fuzzy_res["matches"])
    assert fuzzy_res["general_knowledge"] is None

    # Allow general knowledge toggle ON adds clearly labelled note
    gk_res = answer_recall_query(
        db_session,
        user,
        "rize to the levl of your gools systms",
        allow_general_knowledge=True,
        provider=gem,
    )
    assert gk_res["general_knowledge"]["label"] == "Not from your memory"

    # Time-aware query parsing in user's timezone
    tw_oct = parse_time_filter("what did I save in October", "Asia/Kolkata", now_utc=datetime(2026, 12, 1, 5, 0, tzinfo=timezone.utc))
    assert tw_oct is not None
    oct_res = answer_recall_query(db_session, user, "systems in October", provider=gem)
    assert oct_res["status"] == "matched"
    assert all(m["note_id"] != str(n2.id) for m in oct_res["matches"])


def test_edit_revision_restore_concurrency_and_trash_purge_guard(db_session, tmp_path: Path, test_db_url: str):
    user = _create_user(db_session)
    gem = FakeGeminiProvider(fail=False)

    n = create_note_raw(db_session, user, "Initial text citing James Clear in Atomic Habits.")
    enrich_note(db_session, n.id, provider=gem)
    orig_created_at = n.created_at

    # Concurrency conflict on stale expected_version
    with pytest.raises(NoteServiceError) as exc_info:
        edit_note_text(db_session, user, n.id, raw_text="Conflict edit", expected_version=99)
    assert exc_info.value.status_code == 409

    # Valid edit increments version, sets updated_at, keeps created_at, cleans up orphan entities!
    n_v2 = edit_note_text(db_session, user, n.id, raw_text="Completely different text with no author.", expected_version=n.version)
    assert n_v2.created_at == orig_created_at
    assert n_v2.updated_at is not None
    assert n_v2.version == 2
    enrich_note(db_session, n_v2.id, provider=gem)
    assert db_session.execute(select(Entity).where(Entity.user_id == user.id, Entity.entity_type == "author")).scalar_one_or_none() is None

    # Revision history & restore
    revs = list_note_revisions(db_session, user.id, n.id)
    assert len(revs) == 2
    v1_rev = [r for r in revs if r.version == 1][0]
    restored = restore_note_revision(db_session, user, n.id, v1_rev.id, expected_version=n_v2.version)
    assert restored.raw_text == "Initial text citing James Clear in Atomic Habits."
    assert restored.version == 3

    # Soft delete -> restore -> permanent delete guard
    soft_delete_note(db_session, user, restored.id)
    assert db_session.execute(select(Note).where(Note.id == restored.id)).scalar_one().deleted_at is not None
    restore_trashed_note(db_session, user, restored.id)
    assert db_session.execute(select(Note).where(Note.id == restored.id)).scalar_one().deleted_at is None

    # Cannot permanently delete without trashing first
    with pytest.raises(NoteServiceError, match="moved to Trash"):
        permanent_delete_note(db_session, user, restored.id, confirm=True)

    # Purge 30-day trash guard: refuses without recent verified backup!
    soft_delete_note(db_session, user, restored.id)
    restored.deleted_at = datetime.now(timezone.utc) - timedelta(days=35)
    db_session.commit()

    no_bk_cfg = Settings(
        database_url=test_db_url,
        app_env="test",
        dev_otp_console=False,
        backup_dir=str(tmp_path / "empty_backups"),
        backup_passphrase="test-passphrase-qa1226-only-for-tests",
        backup_confirm_passphrase_saved=True,
    )
    purge_blocked = purge_expired_trash(db_session, settings=no_bk_cfg)
    assert purge_blocked["purged"] == 0
    assert purge_blocked["skipped_reason"] is not None

    # With a verified backup present, >30-day trashed note IS purged
    create_and_verify_backup(tier="manual", settings=no_bk_cfg, database_url=test_db_url, prune=False)
    purge_ok = purge_expired_trash(db_session, settings=no_bk_cfg)
    assert purge_ok["purged"] == 1


def test_daily_digest_idempotency_catchup_timezone_and_unsubscribe(db_session, recording_mailer, tmp_path: Path, test_db_url: str):
    # User in Asia/Kolkata (+05:30) and user in America/New_York (-05:00)
    u_ist = _create_user(db_session, email="ist@qa1226.test", tz="Asia/Kolkata")
    u_ny = _create_user(db_session, email="ny@qa1226.test", tz="America/New_York")

    # Give IST user 3 notes so they get full digest; NY user gets starter (<3 notes)
    for i in range(3):
        create_note_raw(db_session, u_ist, f"IST note #{i + 1}: steady systems compound quietly.")
    create_note_raw(db_session, u_ny, "NY note #1: early thought.")

    cfg = Settings(
        database_url=test_db_url,
        app_env="test",
        dev_otp_console=False,
        backup_dir=str(tmp_path / "backups"),
        backup_passphrase="test-passphrase",
        cron_secret="cron-test-secret",
        app_base_url="http://localhost:8000",
    )
    gem = FakeGeminiProvider(fail=False)

    # 01:00 UTC = 06:30 AM IST (+05:30 -> in 06:00-12:00 window!) and 20:00 prev day NY (outside window!)
    t_0630_ist = datetime(2026, 12, 1, 1, 0, tzinfo=timezone.utc)
    res1 = run_digest_tick(db_session, now_utc=t_0630_ist, provider=gem, settings=cfg)
    assert res1["sent"] == 1
    assert len(recording_mailer.sent) == 1
    assert recording_mailer.sent[0].to_email == "ist@qa1226.test"
    assert "List-Unsubscribe" in recording_mailer.sent[0].headers
    assert "FROM YOUR MEMORY" in recording_mailer.sent[0].text_body

    # Running again at 09:45 IST (04:15 UTC) MUST be idempotent for IST (no second send!), still outside NY
    t_0945_ist = datetime(2026, 12, 1, 4, 15, tzinfo=timezone.utc)
    res2 = run_digest_tick(db_session, now_utc=t_0945_ist, provider=gem, settings=cfg)
    assert res2["sent"] == 0
    assert len(recording_mailer.sent) == 1

    # At 15:00 UTC = 10:00 AM NY (catch-up window 06:00-12:00!) & 20:30 IST -> NY gets starter digest!
    t_1000_ny = datetime(2026, 12, 1, 15, 0, tzinfo=timezone.utc)
    res3 = run_digest_tick(db_session, now_utc=t_1000_ny, provider=gem, settings=cfg)
    assert res3["sent"] == 1
    assert recording_mailer.sent[-1].to_email == "ny@qa1226.test"
    assert "Your memory is just starting" in recording_mailer.sent[-1].text_body

    # Unsubscribe / resubscribe without login + /internal/cron/tick auth
    app = create_app()
    token = sign_unsubscribe_token(str(u_ist.id), cfg)
    with TestClient(app) as client:
        # Note: use app's settings or override; check unsubscribe route works with current settings
        from app.config import get_settings

        real_token = sign_unsubscribe_token(str(u_ist.id), get_settings())
        unsub = client.get(f"/api/digest/unsubscribe?token={real_token}")
        assert unsub.status_code == 200
        assert "unsubscribed" in unsub.text.lower()
        db_session.expire_all()
        assert db_session.execute(select(User).where(User.id == u_ist.id)).scalar_one().digest_unsubscribed is True

        resub = client.post(f"/api/digest/resubscribe?token={real_token}")
        assert resub.status_code == 200
        db_session.expire_all()
        assert db_session.execute(select(User).where(User.id == u_ist.id)).scalar_one().digest_unsubscribed is False

        assert client.post("/internal/cron/tick", headers={"X-Cron-Secret": "wrong"}).status_code == 403
        assert client.post("/internal/cron/tick", headers={"X-Cron-Secret": get_settings().cron_secret}).status_code == 200


def test_gemini_model_fallback_on_404_and_503(monkeypatch):
    from types import SimpleNamespace
    from app.services.gemini_client import GoogleGenAIProvider, reset_gemini_model_health

    reset_gemini_model_health()
    calls: list[str] = []

    class FakeModels:
        def generate_content(self, model, contents, config):
            calls.append(model)
            if model == "gemini-2.0-flash":
                raise RuntimeError("404 NOT_FOUND: models/gemini-2.0-flash is no longer available")
            if model == "gemini-3.5-flash":
                raise RuntimeError("503 UNAVAILABLE: high demand")
            return SimpleNamespace(
                parsed=NoteExtractionSchema(title="Recovered", summary="Worked via fallback.", note_type="thought"),
                text="{}",
            )

    provider = GoogleGenAIProvider(Settings(gemini_api_key="dummy-key", gemini_chat_model="gemini-2.0-flash"))
    monkeypatch.setattr(provider, "_get_client", lambda: SimpleNamespace(models=FakeModels()))
    res = provider.extract_note_metadata("Sample text")
    assert res.title == "Recovered"
    assert calls[0] == "gemini-2.0-flash"
    assert "gemini-3.6-flash" in calls


def test_gemini_model_fallback_on_504_timeout_and_hedging(monkeypatch):
    import time
    from types import SimpleNamespace
    from app.services.gemini_client import GoogleGenAIProvider, reset_gemini_model_health

    reset_gemini_model_health()
    calls: list[str] = []

    # 1. Verify 504 DEADLINE_EXCEEDED and timeout errors fall back cleanly
    class Fake504Models:
        def generate_content(self, model, contents, config):
            calls.append(model)
            if model == "gemini-3.5-flash":
                raise RuntimeError("504 DEADLINE_EXCEEDED: Deadline expired before operation could complete.")
            if model == "gemini-3.6-flash":
                raise RuntimeError("The read operation timed out")
            return SimpleNamespace(
                parsed=NoteExtractionSchema(title="Recovered 504", summary="Handled 504 deadline.", note_type="thought"),
                text="{}",
            )

    provider = GoogleGenAIProvider(Settings(gemini_api_key="dummy-key-504", gemini_chat_model="gemini-3.5-flash"))
    monkeypatch.setattr(provider, "_get_client", lambda: SimpleNamespace(models=Fake504Models()))
    res = provider.extract_note_metadata("Quick thought")
    assert res.title == "Recovered 504"
    assert calls[:3] == ["gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"]

    # Subsequent call automatically skips cooled-down failing models and succeeds in 1 hop
    calls.clear()
    res2 = provider.extract_note_metadata("Second quick thought")
    assert res2.title == "Recovered 504"
    assert calls == ["gemini-3.5-flash-lite"]

    # 2. Verify hedged race outpaces a stalled primary model
    reset_gemini_model_health()
    hedge_calls: list[str] = []

    class FakeSlowPrimaryModels:
        def generate_content(self, model, contents, config):
            hedge_calls.append(model)
            if model == "gemini-3.5-flash":
                time.sleep(0.5)
                raise RuntimeError("504 DEADLINE_EXCEEDED")
            return SimpleNamespace(
                parsed=NoteExtractionSchema(title="Hedge Won", summary="Fast lite backup won.", note_type="thought"),
                text="{}",
            )

    monkeypatch.setattr("app.services.gemini_client._HEDGE_DELAY_SECONDS", 0.05)
    hedge_provider = GoogleGenAIProvider(Settings(gemini_api_key="dummy-key-hedge", gemini_chat_model="gemini-3.5-flash"))
    monkeypatch.setattr(hedge_provider, "_get_client", lambda: SimpleNamespace(models=FakeSlowPrimaryModels()))
    t0 = time.monotonic()
    res3 = hedge_provider.extract_note_metadata("Stalled primary test")
    elapsed = time.monotonic() - t0
    assert res3.title == "Hedge Won"
    assert elapsed < 0.4
    assert "gemini-3.5-flash-lite" in hedge_calls


def test_recall_uuid_sanitization_to_human_titles(db_session):
    import re

    user = _create_user(db_session, email="titles@qa1226.test")
    n1 = create_note_raw(db_session, user, "I noticed my pride gets in the way when answering questions.")
    n1.title = "Humble Self-Reflection"
    n2 = create_note_raw(db_session, user, "Dopamine discipline keeps me focused on building useful habits.")
    n2.title = "Dopamine & Habit Focus"
    db_session.commit()

    gem_seed = FakeGeminiProvider(fail=False)
    for note in (n1, n2):
        note.manual_overrides = {"title": True}
        db_session.commit()
        enrich_note(db_session, note.id, provider=gem_seed)

    class LeakyUuidProvider(FakeGeminiProvider):
        def answer_recall(self, query, candidates, *, allow_general_knowledge=False):
            c0 = candidates[0]
            c1 = candidates[1] if len(candidates) > 1 else c0
            return RecallAnswerSchema(
                found_strong_match=True,
                answer_overview=(
                    f"In note {c0['id']}, you reflect candidly on humility. "
                    f"In note {c1['id']}, you connect dopamine discipline with productive work. "
                    "Unrelated orphan ref 123e4567-e89b-12d3-a456-426614174000 should also vanish."
                ),
                citations=[
                    RecallCitationPlan(
                        note_id=str(c0["id"]),
                        confidence="high",
                        confidence_reason=f"Matched note {c0['id']} strongly.",
                        short_summary=f"Summary referencing {c0['id']} directly.",
                    ),
                    RecallCitationPlan(
                        note_id=str(c1["id"]),
                        confidence="medium",
                        confidence_reason=f"Related to {c1['id']}.",
                        short_summary="Tracks dopamine discipline habits.",
                    ),
                ],
                general_knowledge_addition=None,
            )

    res = answer_recall_query(
        db_session,
        user,
        "what do my notes say about humility and dopamine?",
        provider=LeakyUuidProvider(),
    )
    uuid_re = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
    assert res["status"] == "matched"
    assert not uuid_re.search(res["message"]), f"Raw UUID leaked into message: {res['message']}"
    assert "Humble Self-Reflection" in res["message"]
    assert "Dopamine & Habit Focus" in res["message"]
    for m in res["matches"]:
        assert not uuid_re.search(m["confidence_reason"]), f"UUID leaked into confidence_reason: {m}"
        assert not uuid_re.search(m["short_summary"]), f"UUID leaked into short_summary: {m}"


def test_recall_history_account_persistence_and_user_isolation(db_session):
    u1 = _create_user(db_session, email="hist1@example.com")
    u2 = _create_user(db_session, email="hist2@example.com")
    n1 = create_note_raw(db_session, u1, "James Clear explains that clear systems outlast bursts of motivation.")
    n1.title = "Systems Outlast Motivation"
    n1.manual_overrides = {"title": True}
    db_session.commit()
    gem = FakeGeminiProvider(fail=False)
    enrich_note(db_session, n1.id, provider=gem)
    set_gemini_provider_override(gem)

    app = create_app()
    try:
        with TestClient(app) as c1, TestClient(app) as c2:
            r_login1 = c1.post("/api/auth/login", json={"email": "hist1@example.com", "password": "StrongPass123!"})
            assert r_login1.status_code == 200
            csrf1 = {"X-CSRF-Token": c1.cookies["qa1226_csrf"]}

            r_login2 = c2.post("/api/auth/login", json={"email": "hist2@example.com", "password": "StrongPass123!"})
            assert r_login2.status_code == 200
            csrf2 = {"X-CSRF-Token": c2.cookies["qa1226_csrf"]}

            r_q1 = c1.post(
                "/api/recall",
                json={"query": "systems and motivation", "scope_label": "All memories"},
                headers=csrf1,
            )
            assert r_q1.status_code == 200
            body1 = r_q1.json()
            assert body1["history_item"]["query"] == "systems and motivation"
            hist1_id = body1["history_item"]["id"]

            r_q2 = c1.post(
                "/api/recall",
                json={"query": "what did James Clear say?", "scope_type": "author", "scope_value": "James Clear"},
                headers=csrf1,
            )
            assert r_q2.status_code == 200

            # Listed in newest-first order for user 1 across fresh requests
            hist_list = c1.get("/api/recall/history")
            assert hist_list.status_code == 200
            items = hist_list.json()["items"]
            assert [i["query"] for i in items] == ["what did James Clear say?", "systems and motivation"]
            assert items[0]["scope_label"] == "Author: James Clear"

            # User 2 sees empty history and CANNOT delete user 1's history item
            assert c2.get("/api/recall/history").json()["items"] == []
            assert c2.delete(f"/api/recall/history/{hist1_id}", headers=csrf2).status_code == 404

            # User 1 deletes one item, other remains; then Clear all empties it
            assert c1.delete(f"/api/recall/history/{hist1_id}", headers=csrf1).status_code == 200
            remaining = c1.get("/api/recall/history").json()["items"]
            assert [i["query"] for i in remaining] == ["what did James Clear say?"]

            assert c1.delete("/api/recall/history", headers=csrf1).status_code == 200
            assert c1.get("/api/recall/history").json()["items"] == []
    finally:
        set_gemini_provider_override(None)


def test_ollama_provider_streaming_and_local_ngram_embeddings(monkeypatch):
    import json
    from contextlib import contextmanager
    import httpx
    from app.services.gemini_client import (
        OllamaProvider,
        compute_local_ngram_embedding,
        get_gemini_provider,
        _OLLAMA_AUTO_EMBED_CACHE,
    )

    _OLLAMA_AUTO_EMBED_CACHE.clear()
    cfg = Settings(
        ai_provider="ollama",
        gemini_api_key="",
        ollama_base_url="http://127.0.0.1:11434",
        ollama_chat_model="gemma4:latest",
    )
    assert cfg.active_ai_provider == "ollama"
    assert cfg.active_chat_model == "gemma4:latest"
    provider = get_gemini_provider(cfg)
    assert isinstance(provider, OllamaProvider)

    # Local signed n-gram vectors align closer phrases cleanly with zero network calls
    v1, m1, d1 = compute_local_ngram_embedding("James Clear habit systems compound daily", dim=768)
    v2, _, _ = compute_local_ngram_embedding("Systems for daily habits", dim=768)
    v3, _, _ = compute_local_ngram_embedding("Quantum chromodynamics lattice equations", dim=768)
    assert m1 == "local-ngram-768" and d1 == 768
    sim_related = sum(a * b for a, b in zip(v1, v2))
    sim_unrelated = sum(a * b for a, b in zip(v1, v3))
    assert sim_related > sim_unrelated

    class FakeResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload
            self.text = json.dumps(payload)

        def json(self):
            return self._payload

    monkeypatch.setattr(
        httpx,
        "get",
        lambda *a, **kw: FakeResp(200, {"models": [{"name": "gemma4:latest"}]}),
    )
    emb_vec, emb_model, emb_dim = provider.embed_text("Atomic habits systems")
    assert emb_model == "local-ngram-768"
    assert emb_dim == 768
    assert len(emb_vec) == 768

    stream_lines = [
        json.dumps({"message": {"thinking": "Noting author James Clear..."}, "done": False}),
        json.dumps({"message": {"content": '{"title":"Habit Systems","summary":"Systems win.",'}, "done": False}),
        json.dumps(
            {
                "message": {
                    "content": '"note_type":"quote","author_or_speaker":"James Clear","source_title":"Atomic Habits","source_type":"book","topics":["Habits"],"tags":["systems"],"importance":0,"importance_reason":"Key quote"}'
                },
                "done": False,
            }
        ),
        json.dumps({"done": True, "done_reason": "stop", "eval_count": 48, "prompt_eval_count": 32, "eval_duration": 2_000_000_000, "load_duration": 50_000_000}),
    ]

    class FakeStreamResponse:
        status_code = 200

        def iter_lines(self):
            return iter(stream_lines)

    @contextmanager
    def fake_stream(*args, **kwargs):
        yield FakeStreamResponse()

    monkeypatch.setattr(httpx, "stream", fake_stream)
    events: list[dict] = []
    extracted = provider.extract_note_metadata_stream(
        "From James Clear's Atomic Habits: Systems win.",
        on_event=events.append,
    )
    assert extracted.title == "Habit Systems"
    assert extracted.author_or_speaker == "James Clear"
    assert extracted.source_title == "Atomic Habits"
    assert extracted.importance == 3  # 0 clamped safely to default 3
    assert any(e.get("phase") == "done" and e.get("tokens") == 48 for e in events)
    assert any("Habit Systems" in str(e.get("stream_text") or "") for e in events)

    # Connection error maps cleanly to GeminiUnavailableError so Save-First keeps raw note pending
    @contextmanager
    def broken_stream(*args, **kwargs):
        raise httpx.ConnectError("Connection refused")
        yield

    monkeypatch.setattr(httpx, "stream", broken_stream)
    with pytest.raises(GeminiUnavailableError, match="Cannot reach local Ollama"):
        provider.extract_note_metadata("Still safely saved.")


def test_recall_stream_endpoint_emits_stages_and_persists_history(db_session):
    import json

    user = _create_user(db_session, email="stream_recall@example.com")
    n1 = create_note_raw(
        db_session,
        user,
        "From James Clear's Atomic Habits: Systems beat goals over long horizons.",
    )
    n1.title = "Systems Beat Goals"
    n1.manual_overrides = {"title": True}
    db_session.commit()

    gem = FakeGeminiProvider(fail=False)
    enrich_note(db_session, n1.id, provider=gem)
    set_gemini_provider_override(gem)

    app = create_app()
    try:
        with TestClient(app) as client:
            r_login = client.post(
                "/api/auth/login",
                json={"email": "stream_recall@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}

            events: list[dict] = []
            with client.stream(
                "POST",
                "/api/recall/stream",
                json={"query": "systems beat goals", "scope_label": "All memories"},
                headers=csrf,
            ) as resp:
                assert resp.status_code == 200
                for raw_line in resp.iter_lines():
                    line = raw_line if isinstance(raw_line, str) else raw_line.decode("utf-8")
                    if line.startswith("data: "):
                        events.append(json.loads(line[6:]))

            stages_seen = {ev.get("stage") for ev in events}
            assert {
                "Parsing query",
                "Embedding query",
                "Hybrid search",
                "Synthesizing answer",
                "Complete",
            }.issubset(stages_seen)

            done_events = [ev for ev in events if ev.get("stage") == "Complete" and ev.get("status") == "completed"]
            assert len(done_events) == 1
            result_payload = done_events[0]["result"]
            assert result_payload["status"] == "matched"
            assert any(m["note_id"] == str(n1.id) for m in result_payload["matches"])
            assert result_payload["history_item"]["query"] == "systems beat goals"

            hist = client.get("/api/recall/history")
            assert hist.status_code == 200
            assert len(hist.json()["items"]) == 1
    finally:
        set_gemini_provider_override(None)


def test_persona_synthesis_read_only_incremental_and_recall_grounding(db_session):
    user = _create_user(db_session, email="persona@example.com")
    user.name = "Yaswanth Kumar"
    db_session.commit()

    # 1. Seed a third-party quote + personal reflection
    n_quote = create_note_raw(
        db_session,
        user,
        "From James Clear's Atomic Habits: You fall to the level of your systems.",
    )
    n_personal = create_note_raw(
        db_session,
        user,
        "I prefer slow character-driven sci-fi movies over loud action blockbusters.",
    )
    gem = FakeGeminiProvider(fail=False)
    enrich_note(db_session, n_quote.id, provider=gem)
    enrich_note(db_session, n_personal.id, provider=gem)

    # Initial full synthesis
    update_user_persona(db_session, user.id, rebuild_all=True, provider=gem, emit_progress=False)
    db_session.refresh(user)
    initial_bio = user.about_me
    assert "Yaswanth Kumar" in initial_bio
    assert user.about_me_status == "completed"
    # Attribution check: third-party quote flagged is_owner_authored=False, personal note True
    by_id = {n["id"]: n for n in (gem.last_persona_notes or [])}
    assert by_id[str(n_quote.id)]["is_owner_authored"] is False
    assert by_id[str(n_personal.id)]["is_owner_authored"] is True

    # 2. Incremental update: old about_me + new note -> evolved about_me & revision snapshot saved
    n_new = create_note_raw(
        db_session,
        user,
        "Morning walks help me clear my head before coding.",
    )
    enrich_note(db_session, n_new.id, provider=gem)
    update_user_persona(db_session, user.id, trigger_note_id=n_new.id, provider=gem, emit_progress=False)
    db_session.refresh(user)
    assert initial_bio in user.about_me
    assert "Morning walks" in user.about_me

    revs = db_session.execute(
        select(PersonaRevision).where(PersonaRevision.user_id == user.id)
    ).scalars().all()
    assert len(revs) == 2

    # 3. Failing AI preserves previous about_me untouched!
    update_user_persona(
        db_session,
        user.id,
        trigger_note_id=n_new.id,
        provider=FakeGeminiProvider(fail=True),
        emit_progress=False,
    )
    db_session.refresh(user)
    assert user.about_me_status == "failed"
    assert "Morning walks" in user.about_me

    # 4. Recall injects synthesized about_me into grounding prompt
    recall_res = answer_recall_query(
        db_session,
        user,
        "What kind of movies do I like?",
        provider=gem,
    )
    assert recall_res["status"] == "matched"
    assert gem.last_recall_persona == user.about_me

    # 5. API blocks manual PUT editing of about_me while still saving name/links
    set_gemini_provider_override(gem)
    app = create_app()
    try:
        with TestClient(app) as client:
            r_login = client.post(
                "/api/auth/login",
                json={"email": "persona@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}

            r_forbidden = client.put(
                "/api/profile",
                json={"name": "Yaswanth Kumar", "about_me": "Manual override attempt", "social_links": []},
                headers=csrf,
            )
            assert r_forbidden.status_code == 403

            r_ok = client.put(
                "/api/profile",
                json={"name": "Yaswanth Kumar Mallela", "social_links": []},
                headers=csrf,
            )
            assert r_ok.status_code == 200
            assert r_ok.json()["name"] == "Yaswanth Kumar Mallela"
            assert "Morning walks" in r_ok.json()["about_me"]
    finally:
        set_gemini_provider_override(None)


def test_ollama_nomic_embed_prefix_and_resolved_model(monkeypatch):
    import httpx
    from app.services.gemini_client import OllamaProvider, _OLLAMA_AUTO_EMBED_CACHE

    _OLLAMA_AUTO_EMBED_CACHE.clear()
    cfg = Settings(
        ai_provider="ollama",
        ollama_base_url="http://127.0.0.1:11434",
        ollama_chat_model="gemma4:latest",
        ollama_embed_model="",
    )
    provider = OllamaProvider(cfg)

    class FakeResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self):
            return self._payload

    captured_inputs: list[str] = []

    monkeypatch.setattr(
        httpx,
        "get",
        lambda *a, **kw: FakeResp(200, {"models": [{"name": "gemma4:latest"}, {"name": "nomic-embed-text:latest"}]}),
    )

    def fake_post(url, json=None, timeout=None):
        captured_inputs.append(json["input"])
        return FakeResp(200, {"embeddings": [[0.1] * 768]})

    monkeypatch.setattr(httpx, "post", fake_post)

    name, mode = provider.resolved_embed_model()
    assert name == "nomic-embed-text:latest"
    assert mode == "neural"

    _, m_doc, d_doc = provider.embed_text("Deep Work by Cal Newport", task_type="RETRIEVAL_DOCUMENT")
    _, m_q, d_q = provider.embed_text("focus without distraction", task_type="RETRIEVAL_QUERY")
    assert m_doc == "nomic-embed-text:latest" and d_doc == 768
    assert m_q == "nomic-embed-text:latest" and d_q == 768
    assert captured_inputs == [
        "search_document: Deep Work by Cal Newport",
        "search_query: focus without distraction",
    ]


def test_recall_analytics_year_counting_and_map_reduce(db_session):
    from app.services.gemini_client import (
        AnalyticsBatchSchema,
        AnalyticsItemVerdict,
        canonical_source_type,
    )
    from app.services.recall_analytics import classify_recall_intent, rerank_candidates

    # 1. Time filter bounds ("this year", "last year", "past N months", explicit year)
    anchor = datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)
    tw_this_year = parse_time_filter("How many movies have I watched this year?", "Asia/Kolkata", now_utc=anchor)
    assert tw_this_year is not None
    assert "2026" in tw_this_year.description
    assert tw_this_year.start_utc < anchor <= tw_this_year.end_utc

    tw_last_year = parse_time_filter("movies I watched last year", "Asia/Kolkata", now_utc=anchor)
    assert tw_last_year is not None and "2025" in tw_last_year.description

    tw_months = parse_time_filter("books in the past 3 months", "Asia/Kolkata", now_utc=anchor)
    assert tw_months is not None and "past 3 month" in tw_months.description

    tw_year_lit = parse_time_filter("movies watched in 2025", "Asia/Kolkata", now_utc=anchor)
    assert tw_year_lit is not None and "2025" in tw_year_lit.description

    # 2. Canonical source type normalization & Extraction sanitization
    assert canonical_source_type("Film") == "movie"
    assert canonical_source_type("cinema") == "movie"
    assert canonical_source_type("novel") == "book"
    sanitized = sanitize_extraction(
        NoteExtractionSchema(
            title="Interstellar Note",
            summary="Visual sci-fi masterpiece.",
            note_type="thought",
            source_title="Interstellar",
            source_type="Film",
            importance=4,
            importance_reason="High aesthetic impact.",
        )
    )
    assert sanitized.source_type == "movie"

    # 3. Intent router classification
    assert classify_recall_intent("How many movies have I watched this year?") == "analytics"
    assert classify_recall_intent("Summarize everything across all my notes about cinema") == "deep"
    assert classify_recall_intent("What did James Clear say about habits?") == "focused"
    assert classify_recall_intent("movies", explicit_mode="analytics") == "analytics"

    # 4. Stage-2 Reranker reorders Top-25 pool by exact bigram/term coverage + vector + pin
    user = _create_user(db_session, email="analytics@example.com")
    n_low_rrf = create_note_raw(db_session, user, "Deep thoughts on quiet systems design in daily habits.")
    n_high_rrf = create_note_raw(db_session, user, "Random unfocused note with unrelated topics.")
    n_low_rrf.is_pinned = True
    db_session.commit()
    reranked = rerank_candidates(
        "quiet systems design",
        [
            (n_high_rrf, 0.032, {"vector": 0.18, "fts": 0.0, "trigram": 0.05}),
            (n_low_rrf, 0.025, {"vector": 0.85, "fts": 0.25, "trigram": 0.40}),
        ],
        limit=2,
    )
    assert reranked[0][0].id == n_low_rrf.id
    assert "rerank" in reranked[0][2]

    # 5. End-to-end uncapped SQL + Gemma 4 counting past Top-6 limit & Deep Map-Reduce
    class AnalyticsMovieFakeProvider(FakeGeminiProvider):
        def __init__(self):
            super().__init__(fail=False)
            self.last_batch_summaries: list[str] | None = None
            self.verified_batches = 0

        def answer_recall(
            self,
            query: str,
            candidates: list[dict[str, str | None]],
            *,
            allow_general_knowledge: bool = False,
            user_about_me: str | None = None,
            user_name: str | None = None,
            batch_summaries: list[str] | None = None,
        ) -> RecallAnswerSchema:
            self.last_batch_summaries = batch_summaries
            return super().answer_recall(
                query,
                candidates,
                allow_general_knowledge=allow_general_knowledge,
                user_about_me=user_about_me,
                user_name=user_name,
            )

        def verify_analytics_batch(self, query: str, items: list[dict]) -> AnalyticsBatchSchema:
            self.verified_batches += 1
            verdicts: list[AnalyticsItemVerdict] = []
            for it in items:
                raw_low = str(it.get("raw_text") or "").lower()
                if "past lives" in raw_low:
                    verdicts.append(
                        AnalyticsItemVerdict(
                            note_id=str(it["id"]),
                            matches_query=True,
                            item_title="Past Lives",
                            activity_status="watched_or_completed",
                            reason="User explicitly described watching Past Lives in theater.",
                        )
                    )
                elif "oppenheimer" in raw_low:
                    verdicts.append(
                        AnalyticsItemVerdict(
                            note_id=str(it["id"]),
                            matches_query=True,
                            item_title="Oppenheimer",
                            activity_status="planned_or_watchlist",
                            reason="User wants to watch this in the future (watchlist).",
                        )
                    )
                else:
                    verdicts.append(
                        AnalyticsItemVerdict(
                            note_id=str(it["id"]),
                            matches_query=False,
                            item_title=None,
                            activity_status="thought_only",
                            reason="Not a matching watched movie.",
                        )
                    )
            return AnalyticsBatchSchema(items=verdicts)

    gem = AnalyticsMovieFakeProvider()
    now_utc = datetime.now(timezone.utc)

    # 8 distinct watched movies across 9 notes this year (Interstellar appears twice)
    watched_specs = [
        ("Watched Interstellar tonight and loved the score.", "Interstellar", "movie"),
        ("Rewatched Interstellar IMAX docking scene again.", "Interstellar", "Film"),
        ("Watched Inception — layered dream architecture.", "Inception", "movie"),
        ("Watched Dune — immense desert scale and sound.", "Dune", "movie"),
        ("Watched Arrival — deeply moving nonlinear structure.", "Arrival", "movie"),
        ("Watched Parasite — razor sharp social satire.", "Parasite", "movie"),
        ("Watched The Prestige — obsession and craft.", "The Prestige", "movie"),
        ("Loved watching Past Lives in the theater last Friday!", None, None),
    ]
    for raw_text, s_title, s_type in watched_specs:
        note = create_note_raw(db_session, user, raw_text)
        note.source_title = s_title
        note.source_type = canonical_source_type(s_type) if s_type else None
        note.manual_overrides = {"source_title": True, "source_type": True} if s_title else {}
        note.created_at = now_utc - timedelta(hours=1)
        db_session.commit()
        enrich_note(db_session, note.id, provider=gem)

    # 9th movie note in current year -> Everything Everywhere All at Once
    n9 = create_note_raw(db_session, user, "Watched Everything Everywhere All at Once — wild multiverse heart.")
    n9.source_title = "Everything Everywhere All at Once"
    n9.source_type = "movie"
    n9.manual_overrides = {"source_title": True, "source_type": True}
    n9.created_at = now_utc - timedelta(minutes=30)
    db_session.commit()
    enrich_note(db_session, n9.id, provider=gem)

    # Watchlist movie in current year -> MUST be excluded from watched count
    n_watch = create_note_raw(db_session, user, "I really want to watch Oppenheimer in 70mm soon.")
    n_watch.source_title = "Oppenheimer"
    n_watch.source_type = "movie"
    n_watch.manual_overrides = {"source_title": True, "source_type": True}
    n_watch.created_at = now_utc - timedelta(minutes=20)
    db_session.commit()
    enrich_note(db_session, n_watch.id, provider=gem)

    # Backdated movie from last year -> MUST be excluded by "this year" filter
    n_old = create_note_raw(db_session, user, "Watched The Matrix last year and still think about it.")
    n_old.source_title = "The Matrix"
    n_old.source_type = "movie"
    n_old.manual_overrides = {"source_title": True, "source_type": True}
    n_old.created_at = now_utc.replace(year=now_utc.year - 1)
    db_session.commit()
    enrich_note(db_session, n_old.id, provider=gem)

    # Uncapped SQL Analytics counting ("this year" -> breaks cleanly past Top-6!)
    res = answer_recall_query(
        db_session,
        user,
        "How many movies have I watched this year?",
        mode="auto",
        provider=gem,
    )
    assert res["status"] == "matched"
    assert res["route"] == "analytics"
    assert res["analytics"] is not None
    assert res["analytics"]["total_matching_notes"] == 9
    assert res["analytics"]["unique_items_count"] == 8
    assert res["analytics"]["excluded_watchlist_count"] == 1
    titles = {it["title"]: it["note_count"] for it in res["analytics"]["unique_items"]}
    assert titles.get("Interstellar") == 2
    assert "Past Lives" in titles
    assert "Oppenheimer" not in titles
    assert "The Matrix" not in titles
    assert len(res["matches"]) == 9
    assert gem.verified_batches >= 1

    # Deep Reflection Map-Reduce synthesis across > 6 notes
    res_deep = answer_recall_query(
        db_session,
        user,
        "Summarize everything across all my notes about watched movies",
        mode="auto",
        provider=gem,
    )
    assert res_deep["route"] == "deep"
    assert res_deep["diagnostics"]["map_batches"] >= 1
    assert gem.last_batch_summaries is not None and len(gem.last_batch_summaries) >= 1
    assert all("signals" in m for m in res_deep["matches"])


def test_literal_word_counting_long_note_and_stopword_retrieval(db_session):
    from app.services.gemini_client import _analytics_batch_prompts
    from app.services.recall_analytics import extract_literal_term_query

    # 1. Exact literal term extraction without hijacking category analytics queries
    assert extract_literal_term_query("How many times i used the word happy in all my notes?") == "happy"
    assert extract_literal_term_query("How many times did I mention 'bad habit' in my notes?") == "bad habit"
    assert extract_literal_term_query("How many notes contain the word peace?") == "peace"
    assert extract_literal_term_query("How many movies have I watched this year?") is None

    # 2. Long note (> 1,000 chars) preserves late words past char 500 in analytics batch prompts
    long_note_text = (
        "Hey! In my opinion we should not talk about the thing that makes us sad just for talking about it. "
        + ("Reflecting calmly on habits, resilience, emotional control, and mindset every morning. " * 9)
        + "One should find reason to stay happy, find peace in everything. "
        + "'Being happy should not be a choice, it should be the only option. Don't make anyone sad.' -me"
    )
    assert len(long_note_text) > 900
    _, prompt_body = _analytics_batch_prompts(
        "How many notes discuss finding peace?",
        [{"id": "n1", "title": "Well-being", "raw_text": long_note_text, "topics": ["well-being"]}],
    )
    assert "stay happy" in prompt_body
    assert "Being happy should not be a choice" in prompt_body

    # 3. Deterministic exact word occurrence count + no false positives from 'used'/'word' notes
    user = _create_user(db_session, email="wordcount@example.com")
    n_happy = create_note_raw(db_session, user, long_note_text)
    n_happy.title = "Managing Sadness and Mental Well-being"
    n_happy.manual_overrides = {"title": True}

    n_other1 = create_note_raw(
        db_session,
        user,
        "I used a different word entirely when writing about humility and arrogance yesterday.",
    )
    n_other2 = create_note_raw(
        db_session,
        user,
        "Building local AI software notes every day keeps my memory vault reliable.",
    )
    db_session.commit()

    class NoLLMVerifyProvider(FakeGeminiProvider):
        def verify_analytics_batch(self, query: str, items: list[dict]):
            raise AssertionError("Literal word count should not invoke LLM batch verification")

    gem = NoLLMVerifyProvider(fail=False)
    for n in (n_happy, n_other1, n_other2):
        enrich_note(db_session, n.id, provider=gem)

    res = answer_recall_query(
        db_session,
        user,
        "How many times i used the word happy in all my notes?",
        mode="auto",
        provider=gem,
    )
    assert res["status"] == "matched"
    assert res["route"] == "analytics"
    assert res["analytics"]["literal_term"] == "happy"
    assert res["analytics"]["unique_items_count"] == 2
    assert res["analytics"]["total_matching_notes"] == 1
    assert len(res["matches"]) == 1
    assert res["matches"][0]["note_id"] == str(n_happy.id)
    assert res["matches"][0]["signals"]["exact_matches"] == 2
    assert 'Used **"happy"** **2 time(s)**' in res["message"] or 'used **"happy"** **2 time(s)**' in res["message"].lower()

    # Zero-match literal count reports clean missing term response
    res_zero = answer_recall_query(
        db_session,
        user,
        "How many times did I use the word xylophone in all my notes?",
        mode="auto",
        provider=gem,
    )
    assert res_zero["status"] == "not_found"
    assert res_zero["analytics"]["literal_term"] == "xylophone"
    assert res_zero["analytics"]["unique_items_count"] == 0

    # 4. Stopword-heavy Focused query still retrieves late keyword 'happy' at rank #1
    res_focused = answer_recall_query(
        db_session,
        user,
        "Can you check every memory where I talked about staying happy in all my saved notes?",
        mode="focused",
        provider=gem,
    )
    assert res_focused["status"] == "matched"
    assert res_focused["matches"][0]["note_id"] == str(n_happy.id)

    # 5. Subject-before-aux natural phrasings ("i have mentioned god", "talked about ...", "does ... appear")
    assert extract_literal_term_query("How many times i have mentioned god in my notes") == "god"
    assert extract_literal_term_query("How many times i talked about divinity in my notes?") == "divinity"
    assert extract_literal_term_query("How often does faith appear in my notes?") == "faith"

    god_text = (
        "Debate between whether god created us or science. For now in my mind god was never there. "
        "Does god do the same thing? Why humans pray to god? Don't punish me, god has his plans."
    )
    n_god = create_note_raw(db_session, user, god_text)
    n_god.title = "Thoughts on Creation, Divinity, and Human Nature"
    n_god.manual_overrides = {"title": True}
    db_session.commit()
    enrich_note(db_session, n_god.id, provider=gem)

    res_god = answer_recall_query(
        db_session,
        user,
        "How many times i have mentioned god in my notes",
        mode="auto",
        provider=gem,
    )
    assert res_god["status"] == "matched"
    assert res_god["route"] == "analytics"
    assert res_god["analytics"]["literal_term"] == "god"
    assert res_god["analytics"]["unique_items_count"] == 5
    assert res_god["analytics"]["total_matching_notes"] == 1
    assert res_god["matches"][0]["signals"]["exact_matches"] == 5



