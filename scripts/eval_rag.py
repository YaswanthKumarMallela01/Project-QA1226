from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from sqlalchemy import create_engine, text

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.db import get_session_factory, reset_engine  # noqa: E402
from app.services.backup import _replace_db_in_url  # noqa: E402
from app.services.rag_eval import format_eval_markdown, run_rag_evaluation  # noqa: E402


def _prepare_isolated_eval_db() -> str:
    """Create/upgrade dedicated `qa1226_test` DB so live `qa1226` user data is never touched."""
    base_url = get_settings().database_url.replace("@localhost:", "@127.0.0.1:")
    eval_db = "qa1226_test"
    admin_url = _replace_db_in_url(base_url, "postgres")
    test_url = _replace_db_in_url(base_url, eval_db)

    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT", future=True)
    try:
        with admin_engine.connect() as conn:
            conn.execute(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = :db AND pid <> pg_backend_pid()"
                ),
                {"db": eval_db},
            )
            conn.execute(text(f'DROP DATABASE IF EXISTS "{eval_db}"'))
            conn.execute(text(f'CREATE DATABASE "{eval_db}"'))
    finally:
        admin_engine.dispose()

    from alembic import command
    from app.services.migrations import get_alembic_config

    cfg = get_alembic_config(test_url)
    cfg.attributes["pre_migration_backup_verified"] = True
    command.upgrade(cfg, "head")

    os.environ["DATABASE_URL"] = test_url
    os.environ["APP_ENV"] = "test"
    get_settings.cache_clear()
    reset_engine(test_url)
    return test_url


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run reproducible offline RAG evaluation suite (Recall@3, Recall@6, MRR, Citation Faithfulness, Hallucination Traps) on isolated qa1226_test DB."
    )
    parser.add_argument(
        "--provider",
        choices=["mock", "ollama", "auto"],
        default="mock",
        help="Evaluation provider: 'mock' (fast deterministic local semantic eval), 'ollama' (real gemma4/nomic-embed), or 'auto'.",
    )
    parser.add_argument(
        "--retrieval-only",
        action="store_true",
        help="Skip full LLM synthesis and benchmark retrieval + SQL analytics + hallucination guard speed/metrics directly.",
    )
    parser.add_argument("--dataset", type=Path, default=None, help="Optional custom dataset JSON path.")
    parser.add_argument("--output", type=Path, default=None, help="Write structured JSON benchmark report to this file.")
    parser.add_argument("--compare", type=Path, default=None, help="Compare against an earlier JSON report baseline.")
    parser.add_argument("--json", action="store_true", help="Print JSON output instead of Markdown.")
    parser.add_argument("--min-recall6", type=float, default=0.80, help="Fail non-zero if Recall@6 falls below threshold.")
    args = parser.parse_args(argv)

    _prepare_isolated_eval_db()
    baseline = json.loads(args.compare.read_text(encoding="utf-8")) if args.compare and args.compare.exists() else None

    with get_session_factory()() as db:
        report = run_rag_evaluation(
            db,
            provider_mode=args.provider,
            retrieval_only=args.retrieval_only,
            dataset_path=args.dataset,
            progress_cb=lambda msg: print(f"[eval] {msg}", file=sys.stderr),
        )

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"[eval] Saved report to {args.output}", file=sys.stderr)

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_eval_markdown(report, baseline=baseline))

    if report["summary"]["recall_at_6"] < args.min_recall6 or report["summary"]["hallucination_guard_rate"] < 1.0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
