from __future__ import annotations

import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.logging_config import log_event
from app.models import EmailOtp, User, UserSession
from app.services.mailer import OutboundEmail, get_mailer
from app.services.security import (
    check_and_record_rate_limit,
    compute_otp_hmac,
    escape_html,
    generate_otp_code,
    hash_password,
    hash_session_token,
    validate_timezone,
    verify_otp_hmac,
    verify_password,
)

logger = logging.getLogger("qa1226.auth")

OTP_EXPIRY_MINUTES = 10
OTP_MAX_ATTEMPTS = 5
OTP_RESEND_COOLDOWN_SECONDS = 60
SESSION_TTL_DAYS = 30


class AuthError(Exception):
    def __init__(self, message: str, status_code: int = 400, code: str = "AUTH_ERROR"):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


def _normalize_email(email: str) -> str:
    return email.strip().lower()


def _send_otp_email(email: str, otp_code: str, purpose: str, settings: Settings) -> None:
    action = "verify your account" if purpose == "verify_email" else "reset your password"
    subject = f"Your Project -QA1226 code: {otp_code} (expires in 10 minutes)"
    text_body = (
        f"Your 6-digit verification code to {action} is: {otp_code}\n\n"
        f"This code expires in {OTP_EXPIRY_MINUTES} minutes.\n"
        "If you cannot find this email later, please check your spam or junk folder.\n"
        "If you did not request this code, you can safely ignore this message.\n"
    )
    html_body = (
        f"<div style='font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;"
        f"background:#E3FDFD;color:#0F3D40;border-radius:16px;'>"
        f"<div style='background:#CBF1F5;padding:24px;border-radius:12px;border:1px solid #A6E3E9;'>"
        f"<h2 style='margin:0 0 12px 0;color:#0F3D40;'>Project -QA1226</h2>"
        f"<p style='margin:0 0 16px 0;'>Use this 6-digit code to {escape_html(action)}:</p>"
        f"<div style='font-size:32px;font-weight:700;letter-spacing:6px;background:#E3FDFD;padding:14px 20px;"
        f"border-radius:10px;text-align:center;color:#0F3D40;border:1px solid #A6E3E9;'>{escape_html(otp_code)}</div>"
        f"<p style='margin:16px 0 0 0;font-size:14px;'>This code expires in <strong>{OTP_EXPIRY_MINUTES} minutes</strong>.</p>"
        f"<p style='margin:8px 0 0 0;font-size:13px;opacity:0.85;'>Can't find future messages? Check your spam folder.</p>"
        f"</div></div>"
    )
    get_mailer(settings).send(
        OutboundEmail(to_email=email, subject=subject, text_body=text_body, html_body=html_body)
    )


def _issue_otp(
    db: Session,
    *,
    user: User | None,
    email: str,
    purpose: str,
    client_ip: str,
    settings: Settings,
    now: datetime | None = None,
    enforce_cooldown: bool = True,
) -> EmailOtp | None:
    ts = now or datetime.now(timezone.utc)
    norm_email = _normalize_email(email)

    allowed_email, _ = check_and_record_rate_limit(
        db, bucket=f"otp_email:{purpose}:{norm_email}", max_events=10, window_seconds=3600, now=ts
    )
    allowed_ip, _ = check_and_record_rate_limit(
        db, bucket=f"otp_ip:{purpose}:{client_ip}", max_events=25, window_seconds=3600, now=ts
    )
    if not allowed_email or not allowed_ip:
        raise AuthError("Too many code requests. Please wait a little before trying again.", 429, "RATE_LIMITED")

    if enforce_cooldown:
        latest = db.execute(
            select(EmailOtp)
            .where(
                EmailOtp.email == norm_email,
                EmailOtp.purpose == purpose,
                EmailOtp.used_at.is_(None),
            )
            .order_by(EmailOtp.created_at.desc())
            .limit(1)
        ).scalar_one_or_none()
        if latest is not None:
            elapsed = (ts - latest.last_sent_at).total_seconds()
            if elapsed < OTP_RESEND_COOLDOWN_SECONDS:
                wait_sec = int(OTP_RESEND_COOLDOWN_SECONDS - elapsed) + 1
                raise AuthError(
                    f"Please wait {wait_sec} seconds before requesting another code.",
                    429,
                    "RESEND_COOLDOWN",
                )

    # Invalidate previous unused OTPs for this email+purpose
    db.execute(
        delete(EmailOtp).where(
            EmailOtp.email == norm_email,
            EmailOtp.purpose == purpose,
            EmailOtp.used_at.is_(None),
        )
    )

    code = generate_otp_code()
    salt = secrets.token_hex(16)
    otp_row = EmailOtp(
        user_id=user.id if user else None,
        email=norm_email,
        purpose=purpose,
        otp_hmac=compute_otp_hmac(norm_email, purpose, code, salt, settings),
        salt=salt,
        attempts=0,
        expires_at=ts + timedelta(minutes=OTP_EXPIRY_MINUTES),
        last_sent_at=ts,
        created_at=ts,
    )
    db.add(otp_row)
    db.flush()

    if user is not None:
        _send_otp_email(norm_email, code, purpose, settings)
    log_event(logger, logging.INFO, "OTP issued", purpose=purpose, email=norm_email)
    return otp_row


def signup_user(
    db: Session,
    *,
    email: str,
    password: str,
    confirm_password: str,
    timezone_name: str,
    client_ip: str,
    settings: Settings | None = None,
) -> User:
    cfg = settings or get_settings()
    norm_email = _normalize_email(email)

    if len(password) < 8:
        raise AuthError("Password must be at least 8 characters.", 422, "WEAK_PASSWORD")
    if password != confirm_password:
        raise AuthError("Passwords do not match.", 422, "PASSWORD_MISMATCH")

    try:
        tz = validate_timezone(timezone_name)
    except ValueError as exc:
        raise AuthError(str(exc), 422, "INVALID_TIMEZONE") from exc

    existing = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    if existing is not None:
        if existing.is_verified:
            raise AuthError("An account with this email already exists.", 409, "EMAIL_EXISTS")
        # Unverified account re-attempting signup: update password/tz & resend OTP (respecting cooldown)
        existing.password_hash = hash_password(password)
        existing.timezone = tz
        db.flush()
        _issue_otp(
            db,
            user=existing,
            email=norm_email,
            purpose="verify_email",
            client_ip=client_ip,
            settings=cfg,
            enforce_cooldown=True,
        )
        return existing

    user = User(
        email=norm_email,
        password_hash=hash_password(password),
        is_verified=False,
        name="",
        about_me="",
        social_links=[],
        timezone=tz,
    )
    db.add(user)
    db.flush()

    _issue_otp(
        db,
        user=user,
        email=norm_email,
        purpose="verify_email",
        client_ip=client_ip,
        settings=cfg,
        enforce_cooldown=False,
    )
    return user


def _verify_otp_record(
    db: Session,
    *,
    email: str,
    purpose: str,
    otp_code: str,
    client_ip: str,
    settings: Settings,
    now: datetime | None = None,
) -> EmailOtp:
    ts = now or datetime.now(timezone.utc)
    norm_email = _normalize_email(email)

    allowed_ip, _ = check_and_record_rate_limit(
        db, bucket=f"otp_verify_ip:{purpose}:{client_ip}", max_events=30, window_seconds=3600, now=ts
    )
    if not allowed_ip:
        raise AuthError("Too many verification attempts. Please try again later.", 429, "RATE_LIMITED")

    record = db.execute(
        select(EmailOtp)
        .where(
            EmailOtp.email == norm_email,
            EmailOtp.purpose == purpose,
            EmailOtp.used_at.is_(None),
        )
        .order_by(EmailOtp.created_at.desc())
        .limit(1)
    ).scalar_one_or_none()

    if record is None:
        raise AuthError("Invalid or expired verification code.", 400, "INVALID_OTP")
    if record.expires_at <= ts:
        raise AuthError("Verification code has expired. Please request a new code.", 400, "OTP_EXPIRED")
    if record.attempts >= OTP_MAX_ATTEMPTS:
        raise AuthError("Maximum verification attempts reached. Please request a new code.", 429, "OTP_LOCKED")

    if not verify_otp_hmac(norm_email, purpose, otp_code.strip(), record.salt, record.otp_hmac, settings):
        record.attempts += 1
        db.commit()  # Persist attempt increment even though we raise
        remaining = max(0, OTP_MAX_ATTEMPTS - record.attempts)
        if remaining == 0:
            raise AuthError("Maximum verification attempts reached. Please request a new code.", 429, "OTP_LOCKED")
        raise AuthError("Invalid or expired verification code.", 400, "INVALID_OTP")

    record.used_at = ts
    db.flush()
    return record


def verify_signup_otp(
    db: Session,
    *,
    email: str,
    otp_code: str,
    client_ip: str,
    settings: Settings | None = None,
    now: datetime | None = None,
) -> User:
    cfg = settings or get_settings()
    norm_email = _normalize_email(email)
    _verify_otp_record(
        db, email=norm_email, purpose="verify_email", otp_code=otp_code, client_ip=client_ip, settings=cfg, now=now
    )
    user = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    if user is None:
        raise AuthError("Invalid or expired verification code.", 400, "INVALID_OTP")
    user.is_verified = True
    db.flush()
    log_event(logger, logging.INFO, "User verified email", user_id=str(user.id))
    return user


def resend_signup_otp(
    db: Session,
    *,
    email: str,
    client_ip: str,
    settings: Settings | None = None,
    now: datetime | None = None,
) -> None:
    cfg = settings or get_settings()
    norm_email = _normalize_email(email)
    user = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    if user is None or user.is_verified:
        # Still record rate limit to prevent side-channel probing, return generic OK
        check_and_record_rate_limit(
            db, bucket=f"otp_email:verify_email:{norm_email}", max_events=10, window_seconds=3600, now=now
        )
        return
    _issue_otp(
        db,
        user=user,
        email=norm_email,
        purpose="verify_email",
        client_ip=client_ip,
        settings=cfg,
        now=now,
        enforce_cooldown=True,
    )


def create_session(db: Session, user: User, now: datetime | None = None) -> tuple[str, UserSession]:
    ts = now or datetime.now(timezone.utc)
    raw_token = secrets.token_urlsafe(32)
    csrf_token = secrets.token_hex(32)
    sess = UserSession(
        user_id=user.id,
        token_hash=hash_session_token(raw_token),
        csrf_token=csrf_token,
        expires_at=ts + timedelta(days=SESSION_TTL_DAYS),
        created_at=ts,
    )
    db.add(sess)
    db.flush()
    return raw_token, sess


def login_user(
    db: Session,
    *,
    email: str,
    password: str,
    client_ip: str,
    now: datetime | None = None,
) -> tuple[User, str, UserSession]:
    ts = now or datetime.now(timezone.utc)
    norm_email = _normalize_email(email)

    allowed_ip, _ = check_and_record_rate_limit(
        db, bucket=f"login_ip:{client_ip}", max_events=30, window_seconds=900, now=ts
    )
    allowed_email, _ = check_and_record_rate_limit(
        db, bucket=f"login_email:{norm_email}", max_events=15, window_seconds=900, now=ts
    )
    if not allowed_ip or not allowed_email:
        raise AuthError("Too many login attempts. Please try again shortly.", 429, "RATE_LIMITED")

    user = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    if user is None or not verify_password(password, user.password_hash):
        raise AuthError("Invalid email or password", 401, "INVALID_CREDENTIALS")

    if not user.is_verified:
        raise AuthError(
            "Please verify your email address before logging in.",
            403,
            "EMAIL_UNVERIFIED",
        )

    raw_token, sess = create_session(db, user, now=ts)
    log_event(logger, logging.INFO, "User logged in", user_id=str(user.id))
    return user, raw_token, sess


def request_password_reset(
    db: Session,
    *,
    email: str,
    client_ip: str,
    settings: Settings | None = None,
    now: datetime | None = None,
) -> None:
    """Identical outward behavior whether email exists or not (enumeration safe)."""
    cfg = settings or get_settings()
    ts = now or datetime.now(timezone.utc)
    norm_email = _normalize_email(email)

    user = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    try:
        if user is not None:
            _issue_otp(
                db,
                user=user,
                email=norm_email,
                purpose="reset_password",
                client_ip=client_ip,
                settings=cfg,
                now=ts,
                enforce_cooldown=True,
            )
        else:
            # Record rate limit identically for nonexistent emails without sending email
            allowed_email, _ = check_and_record_rate_limit(
                db, bucket=f"otp_email:reset_password:{norm_email}", max_events=10, window_seconds=3600, now=ts
            )
            allowed_ip, _ = check_and_record_rate_limit(
                db, bucket=f"otp_ip:reset_password:{client_ip}", max_events=25, window_seconds=3600, now=ts
            )
            if not allowed_email or not allowed_ip:
                raise AuthError("Too many code requests. Please wait a little before trying again.", 429, "RATE_LIMITED")
    except AuthError as exc:
        if exc.code == "RESEND_COOLDOWN":
            # Keep forgot-password response uniform to avoid probing account existence via cooldown timing
            return
        raise


def reset_password_with_otp(
    db: Session,
    *,
    email: str,
    otp_code: str,
    new_password: str,
    confirm_password: str,
    client_ip: str,
    settings: Settings | None = None,
    now: datetime | None = None,
) -> None:
    cfg = settings or get_settings()
    norm_email = _normalize_email(email)
    if len(new_password) < 8:
        raise AuthError("Password must be at least 8 characters.", 422, "WEAK_PASSWORD")
    if new_password != confirm_password:
        raise AuthError("Passwords do not match.", 422, "PASSWORD_MISMATCH")

    _verify_otp_record(
        db, email=norm_email, purpose="reset_password", otp_code=otp_code, client_ip=client_ip, settings=cfg, now=now
    )
    user = db.execute(select(User).where(User.email == norm_email)).scalar_one_or_none()
    if user is None:
        raise AuthError("Invalid or expired verification code.", 400, "INVALID_OTP")

    user.password_hash = hash_password(new_password)
    # Invalidate ALL active sessions on password reset
    db.execute(delete(UserSession).where(UserSession.user_id == user.id))
    db.flush()
    log_event(logger, logging.INFO, "Password reset completed and all sessions invalidated", user_id=str(user.id))


def cleanup_expired_auth_records(db: Session, now: datetime | None = None) -> dict[str, int]:
    """Purge expired OTPs, expired sessions, and unverified accounts older than 24h. Never touches verified accounts."""
    ts = now or datetime.now(timezone.utc)
    otp_cutoff = ts - timedelta(hours=1)
    unverified_cutoff = ts - timedelta(hours=24)

    res_otps = db.execute(delete(EmailOtp).where(EmailOtp.expires_at < otp_cutoff))
    res_sessions = db.execute(delete(UserSession).where(UserSession.expires_at < ts))
    res_unverified = db.execute(
        delete(User).where(
            User.is_verified.is_(False),
            User.created_at < unverified_cutoff,
        )
    )
    return {
        "expired_otps": res_otps.rowcount or 0,
        "expired_sessions": res_sessions.rowcount or 0,
        "stale_unverified_users": res_unverified.rowcount or 0,
    }
