from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.db import check_db_health
from app.logging_config import configure_logging, log_event
from app.routers import auth, decisions, digest, health, map as map_router, notes, profile, recall
from app.services.persona import persona_bus
from app.services.scheduler import (
    shutdown_backup_if_stale,
    start_scheduler,
    startup_catchup,
    stop_scheduler,
)

logger = logging.getLogger("qa1226.main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    cfg = get_settings()
    configure_logging()

    ok, err = check_db_health()
    if not ok:
        log_event(logger, logging.CRITICAL, "Database connection failed on startup", error=err)
        raise RuntimeError(f"Database unreachable on startup: {err}")

    log_event(
        logger,
        logging.INFO,
        "Starting Project -QA1226",
        app_env=cfg.app_env,
        ai_provider=cfg.active_ai_provider,
        chat_model=cfg.active_chat_model,
        embed_model=cfg.active_embed_model,
        embed_dim=cfg.gemini_embed_dim,
    )

    startup_catchup(cfg)
    start_scheduler(cfg)
    try:
        yield
    finally:
        persona_bus.wait_all(timeout=2.5)
        stop_scheduler()
        shutdown_backup_if_stale(cfg)
        log_event(logger, logging.INFO, "Project -QA1226 shutdown complete")


def create_app() -> FastAPI:
    cfg = get_settings()
    app = FastAPI(title="Project -QA1226", version="1.0.0", lifespan=lifespan)

    if cfg.app_env == "development":
        app.add_middleware(
            CORSMiddleware,
            allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(notes.router)
    app.include_router(recall.router)
    app.include_router(decisions.router)
    app.include_router(map_router.router)
    app.include_router(profile.router)
    app.include_router(digest.router)

    dist_dir = Path(cfg.frontend_dist_dir)
    assets_dir = dist_dir / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/favicon.ico", include_in_schema=False)
    def serve_favicon():
        icon_file = dist_dir / "favicon.svg"
        if icon_file.exists():
            return FileResponse(str(icon_file), media_type="image/svg+xml")
        raise HTTPException(status_code=404, detail="Favicon not found")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("internal/") or full_path == "health":
            raise HTTPException(status_code=404, detail="Not found")
        index_file = dist_dir / "index.html"
        if index_file.exists():
            candidate = dist_dir / full_path
            if full_path and candidate.exists() and candidate.is_file():
                return FileResponse(str(candidate))
            return FileResponse(str(index_file))
        return {"message": "Project -QA1226 API running. Build frontend with `npm run build` in frontend/."}

    return app


app = create_app()
