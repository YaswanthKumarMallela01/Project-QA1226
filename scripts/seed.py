from __future__ import annotations

import argparse
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import func, select

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import get_session_factory  # noqa: E402
from app.models import Note, NoteChunk, NoteRevision, User  # noqa: E402
from app.services.chunking import chunk_note_text  # noqa: E402
from app.services.enrichment import sync_note_entities  # noqa: E402
from app.services.security import hash_password, sha256_text  # noqa: E402

DEMO_EMAIL = "demo@qa1226.local"

SEED_NOTES = [
    {
        "days_ago": 28,
        "raw_text": "From James Clear's book Atomic Habits: You do not rise to the level of your goals. You fall to the level of your systems.",
        "title": "Systems over goals",
        "summary": "Outcomes depend on daily systems rather than stated goals.",
        "note_type": "quote",
        "author_or_speaker": "James Clear",
        "source_title": "Atomic Habits",
        "source_type": "book",
        "topics": ["habits", "systems", "behavior"],
        "tags": ["habits", "quote"],
        "importance": 5,
        "is_pinned": True,
    },
    {
        "days_ago": 25,
        "raw_text": "Listened to Huberman Lab podcast with Dr. Matthew Walker on sleep: Morning sunlight within 30 minutes of waking anchors the circadian clock and improves evening melatonin release.",
        "title": "Morning light and circadian rhythm",
        "summary": "Viewing morning sunlight shortly after waking regulates circadian timing and sleep quality.",
        "note_type": "podcast-note",
        "author_or_speaker": "Dr. Matthew Walker",
        "source_title": "Huberman Lab",
        "source_type": "podcast",
        "topics": ["sleep", "circadian rhythm", "health"],
        "tags": ["podcast", "sleep"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 22,
        "raw_text": "Note to self: write down messy half-formed thoughts before trying to organize them. Capture first, structure later.",
        "title": "Capture before organizing",
        "summary": "Keep friction low by capturing raw thoughts before sorting them.",
        "note_type": "thought",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["writing", "habits", "pkm"],
        "tags": ["reflection"],
        "importance": 4,
        "is_pinned": True,
    },
    {
        "days_ago": 20,
        "raw_text": "Cal Newport on Deep Work: Clarity about what matters provides clarity about what does not.",
        "title": "Clarity about priorities",
        "summary": "Knowing core priorities makes saying no to distractions straightforward.",
        "note_type": "quote",
        "author_or_speaker": "Cal Newport",
        "source_title": "Deep Work",
        "source_type": "book",
        "topics": ["focus", "priorities", "deep work"],
        "tags": ["book", "focus"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 18,
        "raw_text": "Idea for weekend project: build a small local script that checks disk health and notifies only when something actually needs attention.",
        "title": "Quiet disk health monitor idea",
        "summary": "A low-noise local monitor that alerts only on real issues.",
        "note_type": "idea",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["software", "reliability", "automation"],
        "tags": ["idea"],
        "importance": 3,
        "is_pinned": False,
    },
    {
        "days_ago": 16,
        "raw_text": "In the 3Blue1Brown video on attention in transformers, query and key vectors act like soft database lookups across context tokens.",
        "title": "Attention as soft lookup",
        "summary": "Query-key dot products in transformers resemble soft associative retrieval.",
        "note_type": "video-note",
        "author_or_speaker": "Grant Sanderson",
        "source_title": "3Blue1Brown Attention Video",
        "source_type": "video",
        "topics": ["transformers", "machine learning", "linear algebra"],
        "tags": ["ml", "video"],
        "importance": 5,
        "is_pinned": False,
    },
    {
        "days_ago": 14,
        "raw_text": "Cooking reminder: toast cumin and coriander seeds dry in the skillet for 45 seconds before grinding for much brighter aroma.",
        "title": "Dry toasting whole spices",
        "summary": "Toasting cumin and coriander briefly before grinding deepens flavor.",
        "note_type": "other",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["cooking", "spices"],
        "tags": ["kitchen"],
        "importance": 2,
        "is_pinned": False,
    },
    {
        "days_ago": 12,
        "raw_text": "From Andy Matuschak's notes on Evergreen Notes: Evergreen notes should be atomic, concept-oriented, and densely linked.",
        "title": "Principles of evergreen notes",
        "summary": "Effective personal notes focus on single concepts and rich interconnections.",
        "note_type": "quote",
        "author_or_speaker": "Andy Matuschak",
        "source_title": "Evergreen Notes",
        "source_type": "article",
        "topics": ["pkm", "writing", "learning"],
        "tags": ["notes"],
        "importance": 5,
        "is_pinned": True,
    },
    {
        "days_ago": 10,
        "raw_text": "Podcast takeaway from Dwarkesh Patel interviewing Ilya Sutskever: pretraining compression discovers unexpected structure when data quality is high.",
        "title": "Compression and generalization",
        "summary": "High-quality pretraining data drives strong generalization through compression.",
        "note_type": "podcast-note",
        "author_or_speaker": "Ilya Sutskever",
        "source_title": "Dwarkesh Podcast",
        "source_type": "podcast",
        "topics": ["machine learning", "generalization", "scaling"],
        "tags": ["ai", "podcast"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 9,
        "raw_text": "Walked without headphones for 20 minutes after lunch; noticed three product bugs I had been overlooking all morning.",
        "title": "Unplugged walks aid reflection",
        "summary": "Stepping away from screens without audio creates space for problem solving.",
        "note_type": "thought",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["focus", "habits", "walking"],
        "tags": ["mindfulness"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 8,
        "raw_text": "In Designing Data-Intensive Applications, Martin Kleppmann stresses that a backup you have never tested restoring is not a backup.",
        "title": "Untested backups are not backups",
        "summary": "Regular restore drills are essential to prove backup reliability.",
        "note_type": "quote",
        "author_or_speaker": "Martin Kleppmann",
        "source_title": "Designing Data-Intensive Applications",
        "source_type": "book",
        "topics": ["reliability", "databases", "backups"],
        "tags": ["engineering"],
        "importance": 5,
        "is_pinned": True,
    },
    {
        "days_ago": 7,
        "raw_text": "PostgreSQL pg_trgm word_similarity is great when someone remembers only half a phrase or misspells two words in a quote.",
        "title": "Fuzzy phrase search with pg_trgm",
        "summary": "Trigram word similarity handles misspellings and partial quote recall in Postgres.",
        "note_type": "thought",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": "None",
        "topics": ["databases", "search", "software"],
        "tags": ["postgres"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 6,
        "raw_text": "Watched Rich Hickey's talk Simple Made Easy: simplicity is about lack of interleaving, not familiarity or ease of typing.",
        "title": "Simple vs easy",
        "summary": "Simplicity means untangled components rather than short-term convenience.",
        "note_type": "video-note",
        "author_or_speaker": "Rich Hickey",
        "source_title": "Simple Made Easy",
        "source_type": "video",
        "topics": ["software", "architecture", "simplicity"],
        "tags": ["talk"],
        "importance": 5,
        "is_pinned": False,
    },
    {
        "days_ago": 5,
        "raw_text": "If a habit tool scolds you with broken streak counters, you stop opening it on rough days. Positive cumulative progress keeps the door open.",
        "title": "Gentle habit design",
        "summary": "Cumulative metrics welcome users back instead of punishing missed days.",
        "note_type": "idea",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["habits", "product design", "psychology"],
        "tags": ["design"],
        "importance": 5,
        "is_pinned": True,
    },
    {
        "days_ago": 4,
        "raw_text": "From Oliver Burkeman's Four Thousand Weeks: trying to clear every item from your inbox only speeds up the rate new items arrive.",
        "title": "The efficiency trap",
        "summary": "Completing faster often creates more incoming demands rather than peace.",
        "note_type": "quote",
        "author_or_speaker": "Oliver Burkeman",
        "source_title": "Four Thousand Weeks",
        "source_type": "book",
        "topics": ["priorities", "time", "psychology"],
        "tags": ["book"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 3,
        "raw_text": "Before running a schema migration, automatically dump and verify the database so human mistakes cannot wipe data.",
        "title": "Pre-migration backup gate",
        "summary": "Gate schema migrations behind a verified automated backup.",
        "note_type": "idea",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["reliability", "databases", "backups"],
        "tags": ["safety"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 2,
        "raw_text": "Note from Acquired podcast on Costco: obsess over member trust and keep markups capped even when you have pricing power.",
        "title": "Long-term customer trust",
        "summary": "Capping markups builds compounding loyalty over decades.",
        "note_type": "podcast-note",
        "author_or_speaker": "Ben Gilbert and David Rosenthal",
        "source_title": "Acquired Podcast",
        "source_type": "podcast",
        "topics": ["business", "trust", "systems"],
        "tags": ["podcast"],
        "importance": 3,
        "is_pinned": False,
    },
    {
        "days_ago": 1,
        "raw_text": "Reciprocal rank fusion combines vector similarity, exact keywords, and fuzzy trigrams cleanly without needing fragile score calibration.",
        "title": "Reciprocal rank fusion benefits",
        "summary": "RRF merges heterogeneous search rankings without tuning score scales.",
        "note_type": "thought",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["search", "rag", "software"],
        "tags": ["retrieval"],
        "importance": 4,
        "is_pinned": False,
    },
    {
        "days_ago": 1,
        "raw_text": "Small ritual: write one honest sentence at breakfast about what feels worth attention today.",
        "title": "Morning one-sentence check-in",
        "summary": "Starting the day with a single intentional note sets calm focus.",
        "note_type": "thought",
        "author_or_speaker": None,
        "source_title": None,
        "source_type": None,
        "topics": ["habits", "writing"],
        "tags": ["morning"],
        "importance": 3,
        "is_pinned": False,
    },
    {
        "days_ago": 0,
        "raw_text": "From Richard Hamming's talk You and Your Research: ask yourself what the most important problems in your field are and why you aren't working on them.",
        "title": "Working on important problems",
        "summary": "Periodically reassess whether current work tackles truly meaningful problems.",
        "note_type": "quote",
        "author_or_speaker": "Richard Hamming",
        "source_title": "You and Your Research",
        "source_type": "article",
        "topics": ["priorities", "research", "focus"],
        "tags": ["career"],
        "importance": 5,
        "is_pinned": True,
    },
]


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed ~20 sample notes for the isolated demo user.")
    parser.add_argument("--password", default="DemoPassword123!", help="Demo user password")
    parser.add_argument("--force", action="store_true", help="Allow seeding even if non-demo users exist.")
    args = parser.parse_args()

    factory = get_session_factory()
    db = factory()
    try:
        other_users = int(
            db.execute(
                select(func.count()).select_from(User).where(User.email != DEMO_EMAIL)
            ).scalar_one()
        )
        if other_users > 0 and not args.force:
            print(
                f"Refusing to seed: {other_users} non-demo user(s) exist in database. "
                "Pass --force only if you explicitly want to add the demo account alongside real data.",
                file=sys.stderr,
            )
            return 1

        user = db.execute(select(User).where(User.email == DEMO_EMAIL)).scalar_one_or_none()
        if user is None:
            user = User(
                email=DEMO_EMAIL,
                password_hash=hash_password(args.password),
                is_verified=True,
                name="Demo Explorer",
                about_me="Exploring Project -QA1226 with sample notes.",
                social_links=[{"label": "Project", "url": "https://github.com/YaswanthKumarMallela01/Project-QA1226"}],
                timezone="Asia/Kolkata",
            )
            db.add(user)
            db.flush()

        existing_notes = int(
            db.execute(select(func.count()).select_from(Note).where(Note.user_id == user.id)).scalar_one()
        )
        if existing_notes > 0 and not args.force:
            print(f"Demo user {DEMO_EMAIL} already has {existing_notes} notes. Skipping duplicate seed.")
            return 0

        now = datetime.now(timezone.utc)
        created = 0
        for item in SEED_NOTES:
            ts = now - timedelta(days=int(item["days_ago"]))
            raw_text = str(item["raw_text"])
            source_type = None if item["source_type"] == "None" else item["source_type"]
            note = Note(
                user_id=user.id,
                raw_text=raw_text,
                raw_checksum=sha256_text(raw_text),
                version=1,
                enrichment_status="completed",
                title=item["title"],
                summary=item["summary"],
                note_type=item["note_type"],
                author_or_speaker=item["author_or_speaker"],
                source_title=item["source_title"],
                source_type=source_type,
                topics=item["topics"],
                tags=item["tags"],
                importance=item["importance"],
                importance_reason="Seeded sample note.",
                is_pinned=item["is_pinned"],
                manual_overrides=[],
                created_at=ts,
            )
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
            db.add(
                NoteRevision(
                    note_id=note.id,
                    user_id=user.id,
                    version=1,
                    raw_text=raw_text,
                    raw_checksum=note.raw_checksum,
                    metadata_snapshot={"title": note.title, "note_type": note.note_type},
                    change_reason="initial",
                    created_at=ts,
                )
            )
            sync_note_entities(db, note)
            created += 1

        db.commit()
        print(f"Seeded {created} notes for demo user {DEMO_EMAIL} (password: {args.password}).")
        print(
            "Note: run `python scripts/reindex.py --embeddings-only` (or `--force`) with local Ollama running to populate embeddings."
        )
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
