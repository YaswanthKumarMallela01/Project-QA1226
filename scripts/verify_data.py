from __future__ import annotations

import hashlib
import sys
from pathlib import Path

from sqlalchemy import text

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import get_engine  # noqa: E402


def verify_data_integrity() -> dict[str, object]:
    engine = get_engine()
    issues: list[str] = []
    counts: dict[str, int] = {}

    with engine.connect() as conn:
        for tbl in ("users", "notes", "note_chunks", "note_revisions", "entities", "note_entities", "recall_history", "digest_logs", "backup_records"):
            counts[tbl] = int(conn.execute(text(f"SELECT COUNT(*) FROM public.{tbl}")).scalar_one())

        active_notes = int(conn.execute(text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NULL")).scalar_one())
        trashed_notes = int(conn.execute(text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NOT NULL")).scalar_one())
        pending_enrichments = int(
            conn.execute(text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NULL AND enrichment_status != 'completed'")).scalar_one()
        )

        # Check note raw_checksum integrity
        note_rows = conn.execute(text("SELECT id::text, raw_text, raw_checksum FROM public.notes")).fetchall()
        note_checksum_mismatches = 0
        for nid, raw_text, raw_checksum in note_rows:
            actual = hashlib.sha256(raw_text.encode("utf-8")).hexdigest()
            if actual != raw_checksum:
                note_checksum_mismatches += 1
                issues.append(f"Note {nid} checksum mismatch")

        # Check note_revisions raw_checksum integrity
        rev_rows = conn.execute(text("SELECT id::text, raw_text, raw_checksum FROM public.note_revisions")).fetchall()
        rev_checksum_mismatches = 0
        for rid, raw_text, raw_checksum in rev_rows:
            actual = hashlib.sha256(raw_text.encode("utf-8")).hexdigest()
            if actual != raw_checksum:
                rev_checksum_mismatches += 1
                issues.append(f"Revision {rid} checksum mismatch")

        # Missing embeddings on active notes
        missing_embeddings = int(
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM public.notes n "
                    "WHERE n.deleted_at IS NULL AND ("
                    "NOT EXISTS (SELECT 1 FROM public.note_chunks c WHERE c.note_id = n.id AND c.embedding IS NOT NULL))"
                )
            ).scalar_one()
        )

        # Orphan chunks / revisions / note_entities / entities
        orphan_chunks = int(
            conn.execute(
                text("SELECT COUNT(*) FROM public.note_chunks c LEFT JOIN public.notes n ON c.note_id = n.id WHERE n.id IS NULL")
            ).scalar_one()
        )
        orphan_revisions = int(
            conn.execute(
                text("SELECT COUNT(*) FROM public.note_revisions r LEFT JOIN public.notes n ON r.note_id = n.id WHERE n.id IS NULL")
            ).scalar_one()
        )
        orphan_entities = int(
            conn.execute(
                text("SELECT COUNT(*) FROM public.entities e LEFT JOIN public.note_entities ne ON ne.entity_id = e.id WHERE ne.id IS NULL")
            ).scalar_one()
        )
        if orphan_chunks:
            issues.append(f"{orphan_chunks} orphan note_chunks")
        if orphan_revisions:
            issues.append(f"{orphan_revisions} orphan note_revisions")
        if orphan_entities:
            issues.append(f"{orphan_entities} orphan entities")

    return {
        "counts": counts,
        "active_notes": active_notes,
        "trashed_notes": trashed_notes,
        "pending_enrichments": pending_enrichments,
        "missing_embeddings": missing_embeddings,
        "note_checksum_mismatches": note_checksum_mismatches,
        "rev_checksum_mismatches": rev_checksum_mismatches,
        "orphan_chunks": orphan_chunks,
        "orphan_revisions": orphan_revisions,
        "orphan_entities": orphan_entities,
        "issues": issues,
        "ok": note_checksum_mismatches == 0 and rev_checksum_mismatches == 0 and orphan_chunks == 0 and orphan_revisions == 0,
    }


def main() -> int:
    report = verify_data_integrity()
    print("=== DATA INTEGRITY REPORT ===")
    for k, v in report["counts"].items():
        print(f"  {k:<18}: {v}")
    print(f"  active_notes      : {report['active_notes']}")
    print(f"  trashed_notes     : {report['trashed_notes']}")
    print(f"  pending_enrich    : {report['pending_enrichments']}")
    print(f"  missing_embeddings: {report['missing_embeddings']}")
    print(f"  checksum_errors   : {report['note_checksum_mismatches'] + report['rev_checksum_mismatches']}")
    print(f"  orphan_entities   : {report['orphan_entities']}")
    if report["issues"]:
        print("Issues:")
        for issue in report["issues"]:
            print(f"  - {issue}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
