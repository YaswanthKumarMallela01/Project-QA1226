from __future__ import annotations

import hashlib
import hmac
import html
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from pwdlib import PasswordHash
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.models import RateLimitEvent

# Argon2id via pwdlib (official FastAPI modern standard)
_password_hasher = PasswordHash.recommended()


def hash_password(plain_password: str) -> str:
    return _password_hasher.hash(plain_password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return _password_hasher.verify(plain_password, hashed_password)
    except Exception:
        return False


def generate_otp_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def compute_otp_hmac(email: str, purpose: str, otp_code: str, salt: str, settings: Settings | None = None) -> str:
    cfg = settings or get_settings()
    key = cfg.secret_key.encode("utf-8")
    msg = f"{email.strip().lower()}|{purpose}|{salt}|{otp_code}".encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def verify_otp_hmac(
    email: str,
    purpose: str,
    otp_code: str,
    salt: str,
    expected_hmac: str,
    settings: Settings | None = None,
) -> bool:
    actual = compute_otp_hmac(email, purpose, otp_code, salt, settings)
    return hmac.compare_digest(actual, expected_hmac)


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def sha256_text(text_val: str) -> str:
    return hashlib.sha256(text_val.encode("utf-8")).hexdigest()


def validate_timezone(tz_name: str) -> str:
    cleaned = (tz_name or "UTC").strip()
    try:
        ZoneInfo(cleaned)
        return cleaned
    except Exception as exc:
        raise ValueError(f"Invalid IANA timezone: {cleaned}") from exc


def validate_http_url(url: str) -> str:
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("URL must start with http:// or https:// and include a domain.")
    if len(cleaned) > 500:
        raise ValueError("URL is too long.")
    return cleaned


def sign_unsubscribe_token(user_id: str, settings: Settings | None = None) -> str:
    cfg = settings or get_settings()
    sig = hmac.new(
        cfg.secret_key.encode("utf-8"),
        f"unsub:{user_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{user_id}.{sig}"


def verify_unsubscribe_token(token: str, settings: Settings | None = None) -> str | None:
    cfg = settings or get_settings()
    if "." not in token:
        return None
    user_id, sig = token.split(".", 1)
    expected = hmac.new(
        cfg.secret_key.encode("utf-8"),
        f"unsub:{user_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    if hmac.compare_digest(sig, expected):
        return user_id
    return None


def escape_html(value: str | None) -> str:
    return html.escape(value or "", quote=True)


def check_and_record_rate_limit(
    db: Session,
    *,
    bucket: str,
    max_events: int,
    window_seconds: int,
    now: datetime | None = None,
) -> tuple[bool, int]:
    """DB-backed sliding-window rate limiter. Returns (allowed, current_count)."""
    ts = now or datetime.now(timezone.utc)
    cutoff = ts - timedelta(seconds=window_seconds)

    # Prune old entries for this bucket
    db.execute(
        delete(RateLimitEvent).where(
            RateLimitEvent.bucket == bucket,
            RateLimitEvent.created_at < cutoff,
        )
    )
    cnt = db.execute(
        select(func.count()).select_from(RateLimitEvent).where(
            RateLimitEvent.bucket == bucket,
            RateLimitEvent.created_at >= cutoff,
        )
    ).scalar_one()

    if int(cnt) >= max_events:
        db.flush()
        return False, int(cnt)

    db.add(RateLimitEvent(bucket=bucket, created_at=ts))
    db.flush()
    return True, int(cnt) + 1
