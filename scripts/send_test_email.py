from __future__ import annotations

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from app.services.mailer import OutboundEmail, SmtpMailer  # noqa: E402


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python scripts/send_test_email.py <recipient-email>", file=sys.stderr)
        return 1
    recipient = sys.argv[1].strip()
    cfg = get_settings()
    mailer = SmtpMailer(cfg)
    mailer.send(
        OutboundEmail(
            to_email=recipient,
            subject="Project -QA1226 SMTP test",
            text_body=(
                "Hello!\n\n"
                "This is a live test email from your local Project -QA1226 instance.\n"
                "If you received this, your Gmail SMTP setup is working properly.\n"
            ),
            html_body=(
                "<div style='font-family:system-ui,sans-serif;background:#E3FDFD;padding:20px;color:#0F3D40;'>"
                "<div style='background:#CBF1F5;padding:20px;border-radius:12px;border:1px solid #A6E3E9;'>"
                "<h2>Project -QA1226</h2>"
                "<p>Your SMTP configuration is working properly.</p>"
                "</div></div>"
            ),
        )
    )
    print(f"Test email sent successfully to {recipient}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
