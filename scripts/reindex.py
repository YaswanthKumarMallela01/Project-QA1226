from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from sqlalchemy import delete, select

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.db import get_session_factory  # noqa: E402
from app.logging_config import configure_logging  # noqa: E402
from app.models import Note, NoteChunk, User  # noqa: E402
from app.services.chunking import chunk_note_text  # noqa: E402
from app.services.enrichment import enrich_note  # noqa: E402
from app.services.gemini_client import GeminiUnavailableError, get_gemini_provider  # noqa: E402
from app.services.persona import update_user_persona  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Resumable, rate-limit-aware reindex of embeddings, metadata, entities, and persona portraits."
    )
    parser.add_argument("--force", action="store_true", help="Re-embed and re-extract even already-completed notes.")
    parser.add_argument(
        "--embeddings-only",
        action="store_true",
        help="Rebuild chunk vectors only without overwriting extracted note metadata.",
    )
    parser.add_argument(
        "--persona",
        action="store_true",
        help="Also rebuild each affected user's cinematic About Me persona from all active notes.",
    )
    parser.add_argument("--sleep", type=float, default=0.5, help="Pause in seconds between notes to respect rate limits.")
    parser.add_argument("--user-id", help="Optional specific user UUID to reindex.")
    args = parser.parse_args()

    configure_logging()
    cfg = get_settings()
    gem = get_gemini_provider(cfg)
    target_embed_model, vector_mode = gem.resolved_embed_model()
    print(f"[reindex] Active embed target: {target_embed_model} (mode={vector_mode}, dim={cfg.gemini_embed_dim})")
    factory = get_session_factory()
    db = factory()
    reindexed = 0
    failed = 0
    touched_users: set = set()

    try:
        stmt = select(Note).where(Note.deleted_at.is_(None)).order_by(Note.created_at.asc())
        if args.user_id:
            stmt = stmt.where(Note.user_id == args.user_id)
        notes = list(db.execute(stmt).scalars().all())

        for note in notes:
            touched_users.add(note.user_id)
            if not args.force and note.enrichment_status == "completed":
                # Check if chunks already have current model + dim
                chunks = list(
                    db.execute(select(NoteChunk).where(NoteChunk.note_id == note.id)).scalars().all()
                )
                if chunks and all(
                    c.embedding is not None
                    and c.embedding_model == target_embed_model
                    and c.embedding_dim == cfg.gemini_embed_dim
                    for c in chunks
                ):
                    continue

            # Rebuild chunks from raw_text first if force or missing
            if args.force and not args.embeddings_only:
                db.execute(delete(NoteChunk).where(NoteChunk.note_id == note.id))
                for idx, piece in enumerate(chunk_note_text(note.raw_text)):
                    db.add(
                        NoteChunk(
                            note_id=note.id,
                            user_id=note.user_id,
                            chunk_index=idx,
                            chunk_text=piece,
                        )
                    )
                db.commit()

            try:
                enrich_note(
                    db,
                    note.id,
                    provider=gem,
                    settings=cfg,
                    emit_progress=False,
                    skip_extraction=args.embeddings_only and note.enrichment_status == "completed",
                )
                if note.enrichment_status == "completed":
                    reindexed += 1
                else:
                    failed += 1
            except GeminiUnavailableError as exc:
                print(f"[reindex] Rate limit / API pause at note {note.id}: {exc}")
                failed += 1
                time.sleep(max(args.sleep, 2.0))
                continue

            if args.sleep > 0:
                time.sleep(args.sleep)

        if args.persona:
            user_ids = list(touched_users)
            if args.user_id and not user_ids:
                u = db.execute(select(User).where(User.id == args.user_id)).scalar_one_or_none()
                if u:
                    user_ids = [u.id]
            for uid in user_ids:
                print(f"[reindex] Rebuilding About Me persona for user {uid}...")
                update_user_persona(db, uid, rebuild_all=True, provider=gem, settings=cfg, emit_progress=False)
    finally:
        db.close()

    print(f"Reindex finished: updated={reindexed}, pending_or_failed={failed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
