from __future__ import annotations

import html
import logging
import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.logging_config import log_event
from app.models import DigestLog, Note, User
from app.services.gemini_client import GeminiProvider, GeminiUnavailableError, get_gemini_provider
from app.services.mailer import OutboundEmail, get_mailer
from app.services.security import sign_unsubscribe_token

logger = logging.getLogger("qa1226.digest")


def _select_resurfaced_note(db: Session, user_id: uuid.UUID) -> tuple[Note | None, Note | None]:
    notes = list(
        db.execute(
            select(Note)
            .where(Note.user_id == user_id, Note.deleted_at.is_(None))
            .order_by(
                Note.last_digest_shown_at.asc().nullsfirst(),
                Note.is_pinned.desc(),
                func.coalesce(Note.importance, 3).desc(),
                Note.created_at.desc(),
            )
        ).scalars().all()
    )
    if not notes:
        return None, None
    primary = notes[0]
    secondary = None
    primary_topics = set(t.lower() for t in (primary.topics or []))
    for cand in notes[1:]:
        cand_topics = set(t.lower() for t in (cand.topics or []))
        if primary_topics & cand_topics or (
            primary.author_or_speaker and cand.author_or_speaker == primary.author_or_speaker
        ):
            secondary = cand
            break
    if secondary is None and len(notes) > 1:
        secondary = notes[1]
    return primary, secondary


def _render_digest_email(
    *,
    user: User,
    local_today: date,
    primary: Note | None,
    connection_sentence: str | None,
    question_for_today: str | None,
    starter_thought: str | None,
    settings: Settings,
) -> tuple[str, str, str]:
    display_name = (user.name or "").strip() or "there"
    date_label = local_today.strftime("%a %#d %b") if hasattr(local_today, "strftime") else local_today.isoformat()
    # Cross-platform day formatting without leading zero
    date_label = f"{local_today.strftime('%a')} {local_today.day} {local_today.strftime('%b')}"
    subject = f"Your morning memory - {date_label}"

    unsub_token = sign_unsubscribe_token(str(user.id), settings)
    unsub_url = f"{settings.app_base_url.rstrip('/')}/api/digest/unsubscribe?token={unsub_token}"

    try:
        tz = ZoneInfo(user.timezone or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")

    if primary is not None:
        excerpt = primary.raw_text.strip()
        if len(excerpt) > 400:
            excerpt = excerpt[:397].rstrip() + "..."
        saved_str = primary.created_at.astimezone(tz).strftime("%b %d, %Y at %I:%M %p")
        meta_parts: list[str] = []
        if primary.author_or_speaker:
            meta_parts.append(f"By {primary.author_or_speaker}")
        if primary.source_title:
            meta_parts.append(f"From {primary.source_title}")
        meta_parts.append(f"Saved {saved_str}")
        meta_line = " • ".join(meta_parts)
        open_url = f"{settings.app_base_url.rstrip('/')}/notes?highlight={primary.id}"

        text_lines = [
            f"Good morning, {display_name}.",
            "",
            "FROM YOUR MEMORY",
            f'"{excerpt}"',
            meta_line,
            f"Open in Project -QA1226: {open_url}",
            "",
        ]
        if connection_sentence:
            text_lines.extend(["A CONNECTION", connection_sentence, ""])
        if question_for_today:
            text_lines.extend(["A QUESTION FOR TODAY (prompt)", question_for_today, ""])
        text_lines.extend(["---", f"Unsubscribe from daily digests: {unsub_url}"])
        text_body = "\n".join(text_lines)

        conn_html = (
            f"<tr><td style='padding:16px 24px;background-color:#CBF1F5;border-radius:12px;border:1px solid #A6E3E9;'>"
            f"<div style='font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0F3D40;margin-bottom:6px;'>A connection</div>"
            f"<p style='margin:0;font-size:15px;line-height:1.55;color:#0F3D40;'>{html.escape(connection_sentence)}</p>"
            f"</td></tr><tr><td height='14'></td></tr>"
            if connection_sentence
            else ""
        )
        question_html = (
            f"<tr><td style='padding:16px 24px;background-color:#CBF1F5;border-radius:12px;border:1px solid #A6E3E9;'>"
            f"<div style='font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0F3D40;margin-bottom:6px;'>A question for today · Prompt</div>"
            f"<p style='margin:0;font-size:15px;line-height:1.55;color:#0F3D40;'>{html.escape(question_for_today or '')}</p>"
            f"</td></tr><tr><td height='16'></td></tr>"
            if question_for_today
            else ""
        )
        body_sections = (
            f"<tr><td style='padding:20px 24px;background-color:#CBF1F5;border-radius:12px;border:1px solid #A6E3E9;'>"
            f"<div style='font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0F3D40;margin-bottom:10px;'>From your memory</div>"
            f"<blockquote style='margin:0 0 12px 0;padding:12px 14px;background-color:#E3FDFD;border-left:4px solid #71C9CE;border-radius:6px;font-size:15px;line-height:1.6;color:#0F3D40;'>{html.escape(excerpt)}</blockquote>"
            f"<p style='margin:0 0 16px 0;font-size:13px;color:#0F3D40;opacity:0.85;'>{html.escape(meta_line)}</p>"
            f"<a href='{html.escape(open_url)}' style='display:inline-block;padding:10px 18px;background-color:#71C9CE;color:#0F3D40;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;'>Open in Project -QA1226</a>"
            f"</td></tr><tr><td height='14'></td></tr>"
            f"{conn_html}{question_html}"
        )
        preheader = f"From your memory: {excerpt[:90]}"
    else:
        open_url = settings.app_base_url.rstrip("/")
        thought = starter_thought or "What is one small idea or conversation from yesterday worth keeping before it fades?"
        text_body = (
            f"Good morning, {display_name}.\n\n"
            "Your memory is just starting — add a couple of notes whenever a thought, quote, or podcast idea catches your attention.\n\n"
            "A THOUGHT TO START THE DAY\n"
            f"{thought}\n\n"
            f"Open in Project -QA1226: {open_url}\n\n"
            f"---\nUnsubscribe from daily digests: {unsub_url}\n"
        )
        body_sections = (
            f"<tr><td style='padding:20px 24px;background-color:#CBF1F5;border-radius:12px;border:1px solid #A6E3E9;'>"
            f"<p style='margin:0 0 12px 0;font-size:15px;line-height:1.6;color:#0F3D40;'>Your memory is just starting — save a few thoughts, quotes, or podcast moments as you go.</p>"
            f"<div style='font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0F3D40;margin-bottom:6px;'>A thought to start the day</div>"
            f"<p style='margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#0F3D40;'>{html.escape(thought)}</p>"
            f"<a href='{html.escape(open_url)}' style='display:inline-block;padding:10px 18px;background-color:#71C9CE;color:#0F3D40;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;'>Open in Project -QA1226</a>"
            f"</td></tr><tr><td height='16'></td></tr>"
        )
        preheader = "Your memory is just starting — a gentle thought for today."

    html_body = (
        "<!DOCTYPE html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        "<meta name='color-scheme' content='light dark'>"
        "<style>"
        "@media (prefers-color-scheme: dark) {"
        "  body, .outer-bg { background-color: #0B2628 !important; color: #E3FDFD !important; }"
        "}"
        "</style></head>"
        "<body style='margin:0;padding:0;background-color:#E3FDFD;font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,Helvetica,Arial,sans-serif;color:#0F3D40;'>"
        f"<div style='display:none;max-height:0;overflow:hidden;opacity:0;'>{html.escape(preheader)}</div>"
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' border='0' class='outer-bg' style='background-color:#E3FDFD;padding:24px 12px;'>"
        "<tr><td align='center'>"
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' border='0' style='max-width:600px;'>"
        "<tr><td style='padding:8px 4px 16px 4px;'>"
        "<div style='font-size:13px;font-weight:700;letter-spacing:0.04em;color:#0F3D40;'>Project -QA1226</div>"
        f"<h1 style='margin:6px 0 0 0;font-size:22px;font-weight:700;color:#0F3D40;'>Good morning, {html.escape(display_name)}.</h1>"
        "</td></tr>"
        f"{body_sections}"
        "<tr><td style='padding:8px 4px;font-size:12px;color:#0F3D40;opacity:0.75;'>"
        f"You're receiving your 6:00 AM personal memory digest. <a href='{html.escape(unsub_url)}' style='color:#0F3D40;text-decoration:underline;'>Unsubscribe</a>"
        "</td></tr>"
        "</table></td></tr></table></body></html>"
    )
    return subject, text_body, html_body


def run_digest_tick(
    db: Session,
    *,
    now_utc: datetime | None = None,
    provider: GeminiProvider | None = None,
    settings: Settings | None = None,
) -> dict[str, int]:
    """
    Send daily morning digests to verified, subscribed users whose local time is in [06:00, 12:00)
    and who have no DigestLog row for their local_date. Idempotent via unique (user_id, local_date).
    """
    cfg = settings or get_settings()
    gem = provider or get_gemini_provider(cfg)
    mailer = get_mailer(cfg)
    ts = now_utc or datetime.now(timezone.utc)

    users = list(
        db.execute(
            select(User).where(
                User.is_verified.is_(True),
                User.digest_unsubscribed.is_(False),
            )
        ).scalars().all()
    )

    sent_today_total = int(
        db.execute(
            select(func.count())
            .select_from(DigestLog)
            .where(DigestLog.sent_at >= ts.replace(hour=0, minute=0, second=0, microsecond=0))
        ).scalar_one()
    )

    stats = {"checked": len(users), "sent": 0, "skipped": 0, "failed": 0}

    for user in users:
        if sent_today_total >= cfg.daily_digest_cap:
            log_event(logger, logging.WARNING, "Daily digest send cap reached", cap=cfg.daily_digest_cap)
            break

        try:
            tz = ZoneInfo(user.timezone or "UTC")
        except Exception:
            tz = ZoneInfo("UTC")

        local_dt = ts.astimezone(tz)
        local_today = local_dt.date()

        # Window: 06:00 inclusive through 12:00 exclusive (6 AM + catch-up)
        if not (6 <= local_dt.hour < 12):
            stats["skipped"] += 1
            continue

        already = db.execute(
            select(DigestLog.id).where(
                DigestLog.user_id == user.id,
                DigestLog.local_date == local_today,
            )
        ).scalar_one_or_none()
        if already is not None:
            stats["skipped"] += 1
            continue

        active_count = int(
            db.execute(
                select(func.count())
                .select_from(Note)
                .where(Note.user_id == user.id, Note.deleted_at.is_(None))
            ).scalar_one()
        )

        primary: Note | None = None
        secondary: Note | None = None
        connection_sentence: str | None = None
        question_for_today: str | None = None
        starter_thought: str | None = None

        if active_count < 3:
            try:
                starter = gem.generate_starter_digest_thought()
                starter_thought = starter.thought_for_today
            except GeminiUnavailableError:
                starter_thought = (
                    "What is one conversation, idea, or line you read recently that you want your future self to remember?"
                )
        else:
            primary, secondary = _select_resurfaced_note(db, user.id)
            if primary is not None:
                try:
                    tz_fmt = lambda n: n.created_at.astimezone(tz).strftime("%Y-%m-%d")
                    p_dict = {"raw_text": primary.raw_text, "saved_at": tz_fmt(primary)}
                    s_dict = {"raw_text": secondary.raw_text, "saved_at": tz_fmt(secondary)} if secondary else None
                    insights = gem.generate_digest_insights(p_dict, s_dict)
                    connection_sentence = insights.connection_sentence
                    question_for_today = insights.question_for_today
                except GeminiUnavailableError:
                    connection_sentence = None
                    question_for_today = "How does this memory connect to what you are thinking about today?"

        subject, text_body, html_body = _render_digest_email(
            user=user,
            local_today=local_today,
            primary=primary,
            connection_sentence=connection_sentence,
            question_for_today=question_for_today,
            starter_thought=starter_thought,
            settings=cfg,
        )

        unsub_token = sign_unsubscribe_token(str(user.id), cfg)
        unsub_url = f"{cfg.app_base_url.rstrip('/')}/api/digest/unsubscribe?token={unsub_token}"

        # Insert DigestLog BEFORE/WITH send under unique constraint to guarantee zero duplicate sends
        log_row = DigestLog(
            user_id=user.id,
            local_date=local_today,
            resurfaced_note_id=primary.id if primary else None,
            status="sent",
            sent_at=ts,
        )
        db.add(log_row)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            stats["skipped"] += 1
            continue

        try:
            mailer.send(
                OutboundEmail(
                    to_email=user.email,
                    subject=subject,
                    text_body=text_body,
                    html_body=html_body,
                    headers={
                        "List-Unsubscribe": f"<{unsub_url}>",
                        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                    },
                )
            )
            if primary is not None:
                primary.last_digest_shown_at = ts
            db.commit()
            sent_today_total += 1
            stats["sent"] += 1
        except Exception as exc:
            db.rollback()
            log_event(logger, logging.ERROR, "Failed sending digest email", user_id=str(user.id), error=str(exc))
            stats["failed"] += 1

    return stats
