from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.db import check_db_health
from app.services.backup import newest_verified_backup
from app.services.gemini_client import get_gemini_provider

router = APIRouter(tags=["health"])


@router.get("/health")
@router.get("/api/health")
def health_check():
    cfg = get_settings()
    db_ok, db_err = check_db_health()
    newest = newest_verified_backup(cfg)
    gem = get_gemini_provider(cfg)
    ai_ok, ai_status = gem.check_health()
    embed_model, vector_mode = gem.resolved_embed_model()
    payload = {
        "status": "ok" if db_ok else "degraded",
        "database": "ok" if db_ok else "error",
        "database_error": db_err if not db_ok and cfg.app_env != "production" else None,
        "ai_provider": cfg.active_ai_provider,
        "ai_reachable": ai_ok,
        "ai_status": ai_status,
        "chat_model": cfg.active_chat_model,
        "embed_model": embed_model,
        "vector_mode": vector_mode,
        "embed_hint": (
            "Run `ollama pull nomic-embed-text` then `python scripts/reindex.py --embeddings-only --force` for dense semantic retrieval."
            if cfg.active_ai_provider == "ollama" and vector_mode == "lexical_hash"
            else None
        ),
        "offsite_configured": cfg.offsite_path is not None,
        "last_verified_backup": newest[2].isoformat() if newest else None,
    }
    return JSONResponse(status_code=200 if db_ok else 503, content=payload)
