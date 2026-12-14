from __future__ import annotations

from datetime import datetime, timezone

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import Note, User
from app.services.enrichment import enrich_note
from app.services.gemini_client import _OLLAMA_HEALTH_CACHE, OllamaProvider, set_gemini_provider_override
from app.services.inbox import ingest_drive_inbox, pack_inbox_packet
from app.services.notes import create_note_raw
from app.services.security import hash_password
from tests.test_capture_recall_edit_digest import FakeGeminiProvider


def test_health_ai_reachable_and_pending_queue_endpoints(db_session, monkeypatch):
    _OLLAMA_HEALTH_CACHE.clear()
    cfg_ollama = Settings(ai_provider="ollama", ollama_base_url="http://127.0.0.1:11434", ollama_chat_model="gemma4:latest")
    ollama = OllamaProvider(cfg_ollama)

    # Simulate stopped Ollama daemon -> check_health() returns offline
    monkeypatch.setattr(httpx, "get", lambda *a, **kw: (_ for _ in ()).throw(httpx.ConnectError("connection refused")))
    ok, status_str = ollama.check_health()
    assert ok is False and status_str == "offline"

    # Simulate healthy Ollama daemon -> check_health() returns online (cache cleared)
    _OLLAMA_HEALTH_CACHE.clear()

    class OkResp:
        status_code = 200
        def json(self):
            return {"models": [{"name": "gemma4:latest"}]}

    monkeypatch.setattr(httpx, "get", lambda *a, **kw: OkResp())
    ok2, status_str2 = ollama.check_health()
    assert ok2 is True and status_str2 == "online"

    # Authenticated per-user AI queue status, pending filter & bulk retry (preserves manual overrides)
    user = User(
        email="queue_user@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Queue Tester",
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    n_done = create_note_raw(db_session, user, "Completed note text.")
    enrich_note(db_session, n_done.id, provider=FakeGeminiProvider(fail=False))

    n_pend = create_note_raw(
        db_session,
        user,
        "Saved while Ollama was paused.",
        manual_details={"title": "Keep My Manual Title"},
    )
    n_fail = create_note_raw(db_session, user, "Failed note awaiting Gemma 4 retry.")
    n_fail.enrichment_status = "failed"
    db_session.commit()

    gem = FakeGeminiProvider(fail=False)
    set_gemini_provider_override(gem)
    app = create_app()
    try:
        with TestClient(app) as client:
            h = client.get("/health")
            assert h.status_code == 200
            assert h.json()["ai_reachable"] is True
            assert h.json()["ai_status"] == "online"

            r_login = client.post(
                "/api/auth/login",
                json={"email": "queue_user@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}

            qs = client.get("/api/notes/ai-status")
            assert qs.status_code == 200
            assert qs.json()["pending_count"] == 1
            assert qs.json()["failed_count"] == 1
            assert qs.json()["total_queued"] == 2

            filtered = client.get("/api/notes", params={"enrichment_status": "pending_queue"})
            assert filtered.status_code == 200
            assert filtered.json()["total"] == 2
            assert filtered.json()["pending_count"] == 2

            retried = client.post("/api/notes/retry-pending", headers=csrf)
            assert retried.status_code == 200
            assert retried.json()["queued"] == 2

        db_session.expire_all()
        updated_pend = db_session.execute(select(Note).where(Note.id == n_pend.id)).scalar_one()
        updated_fail = db_session.execute(select(Note).where(Note.id == n_fail.id)).scalar_one()
        assert updated_pend.title == "Keep My Manual Title"
        assert updated_pend.enrichment_status == "completed"
        assert updated_fail.enrichment_status == "completed"
    finally:
        set_gemini_provider_override(None)


def test_encrypted_drive_inbox_ingestion_dedup_timestamp_and_tamper(db_session, tmp_path):
    user = User(
        email="mobile_owner@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Mobile Owner",
        timezone="Asia/Kolkata",
    )
    db_session.add(user)
    db_session.commit()

    inbox_dir = tmp_path / "inbox"
    inbox_dir.mkdir(parents=True)
    cfg = Settings(
        app_env="test",
        backup_passphrase="inbox-secret-passphrase-qa1226",
        backup_offsite_dir=str(tmp_path),
    )

    captured_ts = datetime(2026, 10, 15, 6, 30, 0, tzinfo=timezone.utc)
    note_text = "Mobile drop note: Deep focus requires protecting quiet morning hours."
    pkt1 = pack_inbox_packet(
        user_email="mobile_owner@example.com",
        raw_text=note_text,
        created_at=captured_ts,
        manual_details={"source_title": "Mobile Voice Capture"},
        client_id="pixel-1",
        settings=cfg,
    )
    pkt_dup = pack_inbox_packet(
        user_email="mobile_owner@example.com",
        raw_text=note_text,
        created_at=captured_ts,
        client_id="pixel-dup",
        settings=cfg,
    )
    (inbox_dir / "01_mobile.qa1226.enc").write_bytes(pkt1)
    (inbox_dir / "02_duplicate.qa1226.enc").write_bytes(pkt_dup)
    (inbox_dir / "03_tampered.qa1226.enc").write_bytes(b"corrupted-or-tampered-bytes")

    gem = FakeGeminiProvider(fail=False)
    report = ingest_drive_inbox(
        db_session,
        settings=cfg,
        inbox_dir=inbox_dir,
        enrich_immediately=True,
        provider=gem,
    )

    assert report["scanned"] == 3
    assert report["imported"] == 1
    assert report["duplicates"] == 1
    assert report["rejected"] == 1
    assert report["enriched"] == 1

    # Verify original capture timestamp & enrichment
    notes = db_session.execute(select(Note).where(Note.user_id == user.id)).scalars().all()
    assert len(notes) == 1
    assert notes[0].raw_text == note_text
    assert notes[0].created_at == captured_ts
    assert notes[0].source_title == "Mobile Voice Capture"
    assert notes[0].enrichment_status == "completed"

    # Processed & rejected files archived out of inbox root
    assert (inbox_dir / ".processed" / "01_mobile.qa1226.enc").exists()
    assert (inbox_dir / ".processed" / "02_duplicate.qa1226.enc").exists()
    assert (inbox_dir / ".rejected" / "03_tampered.qa1226.enc").exists()
    assert (inbox_dir / ".rejected" / "03_tampered.qa1226.enc.error.txt").exists()


def test_sse_stream_db_reconciliation_without_in_memory_bus(db_session):
    import threading
    import time
    from app.db import get_session_factory
    from app.services.enrichment import progress_bus

    user = User(
        email="sse_reconcile@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="SSE Owner",
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    # Simulate another worker owning enrichment: status is 'processing' in DB while local progress_bus has no job
    note = create_note_raw(db_session, user, "Cross-worker note reconciliation test.")
    note.enrichment_status = "processing"
    db_session.commit()
    nid = note.id
    with progress_bus._lock:
        progress_bus._history.pop(str(nid), None)
        progress_bus._active_runs.discard(str(nid))

    def complete_in_other_worker():
        time.sleep(0.4)
        with get_session_factory()() as other_db:
            n = other_db.execute(select(Note).where(Note.id == nid)).scalar_one()
            n.enrichment_status = "completed"
            n.title = "Reconciled From DB"
            other_db.commit()

    app = create_app()
    with TestClient(app) as client:
        r_login = client.post(
            "/api/auth/login",
            json={"email": "sse_reconcile@example.com", "password": "StrongPass123!"},
        )
        assert r_login.status_code == 200

        t = threading.Thread(target=complete_in_other_worker, daemon=True)
        t.start()
        with client.stream("GET", f"/api/notes/{nid}/stream") as resp:
            assert resp.status_code == 200
            body = "".join(resp.iter_text())
        t.join(timeout=5)

    assert '"stage": "Stored"' in body
    assert '"enrichment_status": "completed"' in body
    assert "Reconciled From DB" in body
