from __future__ import annotations

import hmac
import html
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import HTMLResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import User
from app.services.digest import run_digest_tick
from app.services.security import verify_unsubscribe_token

router = APIRouter(tags=["digest"])


def _render_unsub_page(title: str, message: str, action_html: str = "") -> str:
    return (
        "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Project -QA1226</title>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'></head>"
        "<body style='margin:0;background:#E3FDFD;color:#0F3D40;font-family:system-ui,-apple-system,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;'>"
        "<div style='max-width:460px;width:100%;background:#CBF1F5;border:1px solid #A6E3E9;border-radius:16px;padding:28px;box-shadow:0 8px 24px rgba(15,61,64,0.08);'>"
        f"<div style='font-size:13px;font-weight:700;margin-bottom:8px;'>Project -QA1226</div>"
        f"<h1 style='margin:0 0 12px 0;font-size:22px;'>{html.escape(title)}</h1>"
        f"<p style='margin:0 0 20px 0;line-height:1.6;'>{html.escape(message)}</p>"
        f"{action_html}"
        "<div style='margin-top:20px;'><a href='/' style='color:#0F3D40;font-size:14px;'>Return to Project -QA1226</a></div>"
        "</div></body></html>"
    )


@router.get("/api/digest/unsubscribe", response_class=HTMLResponse)
def unsubscribe_get(token: str = Query(...), db: Session = Depends(get_db)):
    user_id_str = verify_unsubscribe_token(token)
    if not user_id_str:
        return HTMLResponse(
            _render_unsub_page("Invalid link", "This unsubscribe link is invalid or malformed."),
            status_code=400,
        )
    try:
        uid = uuid.UUID(user_id_str)
    except ValueError:
        return HTMLResponse(_render_unsub_page("Invalid link", "Invalid account identifier."), status_code=400)

    user = db.execute(select(User).where(User.id == uid)).scalar_one_or_none()
    if user is None:
        return HTMLResponse(_render_unsub_page("Account not found", "No matching account was found."), status_code=404)

    user.digest_unsubscribed = True
    db.commit()

    action_html = (
        f"<form method='post' action='/api/digest/resubscribe?token={html.escape(token)}'>"
        "<button type='submit' style='background:#71C9CE;color:#0F3D40;border:none;padding:10px 18px;"
        "border-radius:8px;font-weight:700;cursor:pointer;'>Resubscribe to daily digests</button></form>"
    )
    return HTMLResponse(
        _render_unsub_page(
            "You're unsubscribed",
            "You will no longer receive the 6:00 AM daily memory digest. Your saved notes remain completely untouched.",
            action_html,
        )
    )


@router.post("/api/digest/unsubscribe")
def unsubscribe_one_click(token: str = Query(...), db: Session = Depends(get_db)):
    user_id_str = verify_unsubscribe_token(token)
    if not user_id_str:
        raise HTTPException(status_code=400, detail="Invalid unsubscribe token.")
    user = db.execute(select(User).where(User.id == uuid.UUID(user_id_str))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    user.digest_unsubscribed = True
    db.commit()
    return {"unsubscribed": True}


@router.post("/api/digest/resubscribe", response_class=HTMLResponse)
def resubscribe(token: str = Query(...), db: Session = Depends(get_db)):
    user_id_str = verify_unsubscribe_token(token)
    if not user_id_str:
        return HTMLResponse(_render_unsub_page("Invalid link", "This resubscribe link is invalid."), status_code=400)
    user = db.execute(select(User).where(User.id == uuid.UUID(user_id_str))).scalar_one_or_none()
    if user is None:
        return HTMLResponse(_render_unsub_page("Account not found", "No matching account was found."), status_code=404)

    user.digest_unsubscribed = False
    db.commit()
    return HTMLResponse(
        _render_unsub_page(
            "Resubscribed",
            "Your calm 6:00 AM daily memory digest is active again.",
        )
    )


@router.post("/internal/cron/tick")
def internal_cron_tick(
    x_cron_secret: str | None = Header(default=None, alias="X-Cron-Secret"),
    db: Session = Depends(get_db),
):
    cfg = get_settings()
    if not x_cron_secret or not hmac.compare_digest(x_cron_secret, cfg.cron_secret):
        raise HTTPException(status_code=403, detail="Forbidden")
    stats = run_digest_tick(db, settings=cfg)
    return {"ok": True, "stats": stats}
