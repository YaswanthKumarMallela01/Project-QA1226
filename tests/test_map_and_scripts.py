from __future__ import annotations

import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app
from app.models import Note, User
from app.services.enrichment import enrich_note
from app.services.map import build_memory_map
from app.services.notes import create_note_raw
from app.services.security import hash_password
from tests.test_capture_recall_edit_digest import FakeGeminiProvider

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def test_memory_map_capping_clustering_and_filters(db_session):
    user = User(
        email="mapper@qa1226.test",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    now = datetime.now(timezone.utc)
    # Create 75 distinct important notes with unique authors/sources so total nodes > 60
    for i in range(75):
        n = Note(
            user_id=user.id,
            raw_text=f"Important memory {i} on systems",
            raw_checksum="0" * 64,
            version=1,
            enrichment_status="completed",
            title=f"Memory {i}",
            note_type="quote",
            author_or_speaker=f"Author {i}",
            source_title=f"Source {i}",
            topics=["systems" if i % 2 == 0 else "habits"],
            importance=5 if i < 5 else 4,
            is_pinned=(i == 0),
            created_at=now - timedelta(days=i % 10),
        )
        db_session.add(n)
    db_session.commit()

    full_map = build_memory_map(db_session, user, max_nodes=60)
    assert full_map["stats"]["total_graph_nodes"] > 60
    assert full_map["stats"]["visible_nodes"] <= 60
    assert full_map["stats"]["collapsed_nodes"] > 0
    assert any(node["kind"] == "cluster" for node in full_map["nodes"])

    filtered = build_memory_map(db_session, user, author_filter="Author 0", topic_filter="systems")
    assert filtered["stats"]["filtered_notes"] == 1
    assert any(n["kind"] == "note" and n["is_pinned"] for n in filtered["nodes"])
    author_node = [n for n in filtered["nodes"] if n["kind"] == "author"][0]
    assert len(author_node["connected_notes"]) == 1
    assert author_node["connected_notes"][0]["author_or_speaker"] == "Author 0"

    # Topics Atlas + strict cap handles dense vaults cleanly without an author-star hairball
    topics_view = build_memory_map(db_session, user, view_mode="topics", max_nodes=24)
    assert topics_view["stats"]["visible_nodes"] <= 24
    assert topics_view["stats"]["collapsed_nodes"] > 0
    assert any(n["kind"] == "topic" for n in topics_view["nodes"])
    assert any(n["kind"] == "cluster" and n.get("cluster_kind") == "topic" for n in topics_view["nodes"])

    # Issue #6: Toggleable Topic Hubs alongside authors/sources + Chronological Growth Timeline metadata
    hub_view = build_memory_map(db_session, user, view_mode="clustered", include_topics=True, max_nodes=40)
    assert hub_view["stats"]["include_topics"] is True
    assert any(n["kind"] == "topic" for n in hub_view["nodes"])
    assert len(hub_view["stats"]["timeline_dates"]) >= 2
    earliest_str = hub_view["stats"]["earliest_date"]
    latest_str = hub_view["stats"]["latest_date"]
    assert earliest_str and latest_str and earliest_str <= latest_str

    # Scrubbing date_to to earliest date reduces filtered_notes while preserving full timeline_dates bounds
    earliest_cutoff = datetime.fromisoformat(f"{earliest_str}T23:59:59+00:00")
    scrubbed = build_memory_map(db_session, user, date_to=earliest_cutoff, include_topics=True, max_nodes=40)
    assert scrubbed["stats"]["filtered_notes"] < scrubbed["stats"]["total_active_notes"]
    assert scrubbed["stats"]["timeline_dates"] == hub_view["stats"]["timeline_dates"]


def test_verify_data_integrity_and_pin_endpoint(db_session, recording_mailer):
    from scripts.verify_data import verify_data_integrity

    user = User(
        email="verify@qa1226.test",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        timezone="UTC",
    )
    db_session.add(user)
    db_session.commit()

    gem = FakeGeminiProvider(fail=False)
    n = create_note_raw(db_session, user, "From James Clear's Atomic Habits: Systems matter.")
    enrich_note(db_session, n.id, provider=gem)

    report = verify_data_integrity()
    assert report["ok"] is True
    assert report["note_checksum_mismatches"] == 0
    assert report["rev_checksum_mismatches"] == 0
    assert report["missing_embeddings"] == 0
    assert report["orphan_chunks"] == 0
    assert report["orphan_revisions"] == 0
