from __future__ import annotations

import logging
import smtplib
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formataddr

from app.config import Settings, get_settings
from app.logging_config import log_event

logger = logging.getLogger("qa1226.mailer")


@dataclass
class OutboundEmail:
    to_email: str
    subject: str
    text_body: str
    html_body: str | None = None
    headers: dict[str, str] = field(default_factory=dict)


class Mailer(ABC):
    @abstractmethod
    def send(self, message: OutboundEmail) -> None:
        raise NotImplementedError


class SmtpMailer(Mailer):
    def __init__(self, settings: Settings):
        self.settings = settings

    def send(self, message: OutboundEmail) -> None:
        if not self.settings.smtp_user or not self.settings.smtp_app_password:
            raise RuntimeError(
                "SMTP_USER and SMTP_APP_PASSWORD must be configured to send real emails."
            )
        msg = EmailMessage()
        # MAIL_FROM matches configured SMTP account for Gmail deliverability
        msg["From"] = formataddr((self.settings.mail_from_name, self.settings.smtp_user))
        msg["To"] = message.to_email
        msg["Subject"] = message.subject
        for k, v in message.headers.items():
            msg[k] = v

        msg.set_content(message.text_body)
        if message.html_body:
            msg.add_alternative(message.html_body, subtype="html")

        with smtplib.SMTP(self.settings.smtp_host, self.settings.smtp_port, timeout=30) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(self.settings.smtp_user, self.settings.smtp_app_password)
            server.send_message(msg)

        log_event(
            logger,
            logging.INFO,
            "Email sent via SMTP",
            to=message.to_email,
            subject=message.subject,
        )


class ConsoleMailer(Mailer):
    """Development-only fallback mailer that prints non-secret delivery status (and OTP in dev)."""

    def __init__(self, settings: Settings):
        self.settings = settings

    def send(self, message: OutboundEmail) -> None:
        if self.settings.app_env == "production":
            raise RuntimeError("ConsoleMailer is forbidden in production.")
        print(f"\n[DEV-MAILER] To: {message.to_email} | Subject: {message.subject}")
        if self.settings.dev_otp_console:
            print(message.text_body)
        print("[/DEV-MAILER]\n", flush=True)


class CompositeDevMailer(Mailer):
    """Uses SMTP if configured, and also logs to console when DEV_OTP_CONSOLE=true in development."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.smtp = SmtpMailer(settings)
        self.console = ConsoleMailer(settings)

    def send(self, message: OutboundEmail) -> None:
        if self.settings.app_env == "production" and self.settings.dev_otp_console:
            raise RuntimeError("DEV_OTP_CONSOLE=true is forbidden when APP_ENV=production.")

        if self.settings.dev_otp_console and self.settings.app_env == "development":
            self.console.send(message)

        if self.settings.smtp_user and self.settings.smtp_app_password:
            self.smtp.send(message)
        elif self.settings.app_env == "production":
            raise RuntimeError("SMTP is required in production.")
        elif not self.settings.dev_otp_console:
            raise RuntimeError("Neither SMTP credentials nor DEV_OTP_CONSOLE=true is configured.")


class RecordingMailer(Mailer):
    """In-memory mailer used by automated tests."""

    def __init__(self):
        self.sent: list[OutboundEmail] = []

    def send(self, message: OutboundEmail) -> None:
        self.sent.append(message)


_mailer_override: Mailer | None = None


def set_mailer_override(mailer: Mailer | None) -> None:
    global _mailer_override
    _mailer_override = mailer


def get_mailer(settings: Settings | None = None) -> Mailer:
    if _mailer_override is not None:
        return _mailer_override
    cfg = settings or get_settings()
    if cfg.app_env == "production":
        return SmtpMailer(cfg)
    return CompositeDevMailer(cfg)


def send_admin_alert(subject: str, body: str, settings: Settings | None = None) -> bool:
    cfg = settings or get_settings()
    if not cfg.admin_email:
        log_event(logger, logging.WARNING, "ADMIN_EMAIL unset; cannot send alert email", alert_subject=subject)
        return False
    try:
        mailer = get_mailer(cfg)
        mailer.send(
            OutboundEmail(
                to_email=cfg.admin_email,
                subject=f"[Project -QA1226 Alert] {subject}",
                text_body=body,
            )
        )
        return True
    except Exception as exc:
        log_event(logger, logging.ERROR, "Failed sending admin alert email", error=str(exc), alert_subject=subject)
        return False
