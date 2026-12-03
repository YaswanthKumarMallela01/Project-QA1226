from __future__ import annotations

import sys
from pathlib import Path

from sqlalchemy import text

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.db import check_db_health, get_engine  # noqa: E402
from app.services.backup import check_offsite_configured_warning, newest_verified_backup  # noqa: E402


def main() -> int:
    cfg = get_settings()
    ok, err = check_db_health()
    newest = newest_verified_backup(cfg)
    offsite_ok = check_offsite_configured_warning(cfg)

    print("=== PROJECT -QA1226 STATUS ===")
    print(f"Environment     : {cfg.app_env}")
    print(f"AI provider     : {cfg.active_ai_provider} (chat={cfg.active_chat_model}, embed={cfg.active_embed_model})")
    print(f"Database healthy: {ok}" + (f" ({err})" if err else ""))
    print(f"Offsite backup  : {cfg.offsite_path if offsite_ok else 'WARNING: NOT CONFIGURED'}")
    if newest:
        path, manifest, dt = newest
        print(f"Last backup     : {dt.isoformat()} ({path.name}, encrypted={manifest.get('encrypted')})")
    else:
        print("Last backup     : NONE (WARNING!)")

    if ok:
        with get_engine().connect() as conn:
            db_size = conn.execute(text("SELECT pg_size_pretty(pg_database_size(current_database()))")).scalar_one()
            total_notes = conn.execute(text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NULL")).scalar_one()
            trashed = conn.execute(text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NOT NULL")).scalar_one()
            pending = conn.execute(
                text("SELECT COUNT(*) FROM public.notes WHERE deleted_at IS NULL AND enrichment_status != 'completed'")
            ).scalar_one()
        print(f"DB size         : {db_size}")
        print(f"Active notes    : {total_notes}")
        print(f"Trashed notes   : {trashed}")
        print(f"Pending enrich  : {pending}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
