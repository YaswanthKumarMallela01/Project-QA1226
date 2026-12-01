from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import EmailOtp, User
from app.services.auth import OTP_EXPIRY_MINUTES, OTP_MAX_ATTEMPTS, cleanup_expired_auth_records
from app.services.notes import create_note_raw


def _extract_otp_from_email(text_body: str) -> str:
    m = re.search(r"\b(\d{6})\b", text_body)
    assert m, f"OTP code not found in email body: {text_body}"
    return m.group(1)


def test_dev_otp_console_refused_in_production():
    with pytest.raises(ValueError, match="DEV_OTP_CONSOLE=true is forbidden"):
        Settings(
            app_env="production",
            dev_otp_console=True,
            secret_key="x" * 40,
        )


def test_signup_otp_security_and_login_flow(db_session, recording_mailer):
    app = create_app()
    with TestClient(app) as client:
        # 1. Weak/mismatch password rejected
        bad = client.post(
            "/api/auth/signup",
            json={
                "email": "alice@example.com",
                "password": "short",
                "confirm_password": "short",
                "timezone": "Asia/Kolkata",
            },
        )
        assert bad.status_code == 422

        # 2. Valid signup sends OTP via mailer; raw OTP is NOT stored in DB
        res = client.post(
            "/api/auth/signup",
            json={
                "email": "Alice@Example.com",
                "password": "StrongPassword123!",
                "confirm_password": "StrongPassword123!",
                "timezone": "Asia/Kolkata",
            },
        )
        assert res.status_code == 201
        assert len(recording_mailer.sent) == 1
        otp_code = _extract_otp_from_email(recording_mailer.sent[0].text_body)

        otp_row = db_session.execute(select(EmailOtp)).scalar_one()
        assert otp_row.otp_hmac != otp_code
        assert otp_code not in otp_row.otp_hmac

        # 3. Unverified user cannot log in; gets resend indicator on right password, generic error on wrong password
        wrong_pw = client.post(
            "/api/auth/login",
            json={"email": "alice@example.com", "password": "WrongPassword!"},
        )
        assert wrong_pw.status_code == 401
        assert wrong_pw.json()["detail"]["message"] == "Invalid email or password"

        unverified_login = client.post(
            "/api/auth/login",
            json={"email": "alice@example.com", "password": "StrongPassword123!"},
        )
        assert unverified_login.status_code == 403
        assert unverified_login.json()["detail"]["code"] == "EMAIL_UNVERIFIED"
        assert unverified_login.json()["detail"]["can_resend"] is True

        # 4. 60-second resend cooldown enforced
        cooldown = client.post("/api/auth/resend-otp", json={"email": "alice@example.com"})
        assert cooldown.status_code == 429

        # 5. Wrong OTP increments attempts; max 5 attempts locks
        for _ in range(OTP_MAX_ATTEMPTS):
            r_bad = client.post(
                "/api/auth/verify-otp",
                json={"email": "alice@example.com", "otp": "000000" if otp_code != "000000" else "111111"},
            )
            assert r_bad.status_code in (400, 429)

        locked = client.post("/api/auth/verify-otp", json={"email": "alice@example.com", "otp": otp_code})
        assert locked.status_code == 429

        # 6. Simulate cooldown elapsed -> resend works -> verify succeeds
        otp_row = db_session.execute(select(EmailOtp)).scalar_one()
        otp_row.last_sent_at = datetime.now(timezone.utc) - timedelta(seconds=65)
        db_session.commit()

        resend_ok = client.post("/api/auth/resend-otp", json={"email": "alice@example.com"})
        assert resend_ok.status_code == 200
        new_code = _extract_otp_from_email(recording_mailer.sent[-1].text_body)

        # Simulate expired OTP check first
        otp_row = db_session.execute(select(EmailOtp)).scalar_one()
        otp_row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db_session.commit()
        exp_res = client.post("/api/auth/verify-otp", json={"email": "alice@example.com", "otp": new_code})
        assert exp_res.status_code == 400
        assert exp_res.json()["detail"]["code"] == "OTP_EXPIRED"

        # Restore valid expiry and verify
        otp_row.expires_at = datetime.now(timezone.utc) + timedelta(minutes=OTP_EXPIRY_MINUTES)
        db_session.commit()
        ver_ok = client.post("/api/auth/verify-otp", json={"email": "alice@example.com", "otp": new_code})
        assert ver_ok.status_code == 200
        assert ver_ok.json()["user"]["timezone"] == "Asia/Kolkata"

        # 7. Authenticated /me works
        me = client.get("/api/auth/me")
        assert me.status_code == 200
        assert me.json()["user"]["email"] == "alice@example.com"


def test_forgot_password_enumeration_safety_and_session_invalidation(db_session, recording_mailer):
    app = create_app()
    with TestClient(app) as client:
        # Unknown email vs existing email MUST return identical payload & 200
        res_unknown = client.post("/api/auth/forgot-password", json={"email": "nobody@example.com"})
        assert res_unknown.status_code == 200

        # Sign up + verify real user
        client.post(
            "/api/auth/signup",
            json={
                "email": "bob@example.com",
                "password": "OldPassword123!",
                "confirm_password": "OldPassword123!",
                "timezone": "UTC",
            },
        )
        code = _extract_otp_from_email(recording_mailer.sent[-1].text_body)
        ver = client.post("/api/auth/verify-otp", json={"email": "bob@example.com", "otp": code})
        assert ver.status_code == 200

        res_known = client.post("/api/auth/forgot-password", json={"email": "bob@example.com"})
        assert res_known.status_code == 200
        assert res_known.json() == res_unknown.json()

        reset_code = _extract_otp_from_email(recording_mailer.sent[-1].text_body)
        reset_res = client.post(
            "/api/auth/reset-password",
            json={
                "email": "bob@example.com",
                "otp": reset_code,
                "new_password": "NewPassword456!",
                "confirm_password": "NewPassword456!",
            },
        )
        assert reset_res.status_code == 200

        # All previous sessions MUST be invalidated
        assert client.get("/api/auth/me").status_code == 401
        # Old password rejected, new password works
        assert client.post("/api/auth/login", json={"email": "bob@example.com", "password": "OldPassword123!"}).status_code == 401
        assert client.post("/api/auth/login", json={"email": "bob@example.com", "password": "NewPassword456!"}).status_code == 200


def test_cleanup_expired_auth_records_preserves_verified_users(db_session, recording_mailer):
    from app.services.security import hash_password

    now = datetime.now(timezone.utc)
    verified = User(
        email="verified@example.com",
        password_hash=hash_password("Password123!"),
        is_verified=True,
        created_at=now - timedelta(days=5),
    )
    stale_unverified = User(
        email="stale@example.com",
        password_hash=hash_password("Password123!"),
        is_verified=False,
        created_at=now - timedelta(hours=30),
    )
    db_session.add_all([verified, stale_unverified])
    db_session.commit()
    create_note_raw(db_session, verified, "Verified user memory must never be touched.")

    stats = cleanup_expired_auth_records(db_session, now=now)
    db_session.commit()
    assert stats["stale_unverified_users"] == 1
    assert db_session.execute(select(User).where(User.email == "verified@example.com")).scalar_one_or_none() is not None
    assert db_session.execute(select(User).where(User.email == "stale@example.com")).scalar_one_or_none() is None


def test_strict_per_user_isolation_across_all_endpoints(db_session, recording_mailer):
    app = create_app()

    def signup_and_login(client: TestClient, email: str) -> str:
        client.post(
            "/api/auth/signup",
            json={
                "email": email,
                "password": "Password123!",
                "confirm_password": "Password123!",
                "timezone": "UTC",
            },
        )
        code = _extract_otp_from_email(recording_mailer.sent[-1].text_body)
        r = client.post("/api/auth/verify-otp", json={"email": email, "otp": code})
        assert r.status_code == 200
        return r.json()["csrf_token"]

    with TestClient(app) as client_a, TestClient(app) as client_b:
        csrf_a = signup_and_login(client_a, "usera@example.com")
        csrf_b = signup_and_login(client_b, "userb@example.com")

        # CSRF check: missing header must fail 403
        no_csrf = client_a.post("/api/notes", json={"raw_text": "Secret A memory"})
        assert no_csrf.status_code == 403

        # User A creates a note with unique secret phrase
        created = client_a.post(
            "/api/notes",
            json={"raw_text": "Quantum zebra confidential memory of User A."},
            headers={"X-CSRF-Token": csrf_a},
        )
        assert created.status_code == 201
        note_a = created.json()["note"]
        note_id = note_a["id"]

        # User B attempts to read/search/edit/pin/delete/restore/export User A's note
        assert client_b.get(f"/api/notes/{note_id}").status_code == 404
        assert client_b.get(f"/api/notes/{note_id}/revisions").status_code == 404
        assert client_b.get("/api/notes", params={"q": "Quantum zebra"}).json()["total"] == 0
        assert (
            client_b.put(
                f"/api/notes/{note_id}/text",
                json={"raw_text": "Hacked", "expected_version": 1},
                headers={"X-CSRF-Token": csrf_b},
            ).status_code
            == 404
        )
        assert (
            client_b.patch(
                f"/api/notes/{note_id}/details",
                json={"expected_version": 1, "title": "Hacked"},
                headers={"X-CSRF-Token": csrf_b},
            ).status_code
            == 404
        )
        assert (
            client_b.post(
                f"/api/notes/{note_id}/pin",
                json={"is_pinned": True},
                headers={"X-CSRF-Token": csrf_b},
            ).status_code
            == 404
        )
        assert (
            client_b.delete(f"/api/notes/{note_id}", headers={"X-CSRF-Token": csrf_b}).status_code == 404
        )
        assert (
            client_b.post(f"/api/notes/{note_id}/restore", headers={"X-CSRF-Token": csrf_b}).status_code == 404
        )
        recall_b = client_b.post(
            "/api/recall",
            json={"query": "Quantum zebra confidential"},
            headers={"X-CSRF-Token": csrf_b},
        )
        assert recall_b.status_code == 200
        assert recall_b.json()["status"] == "not_found"
        assert recall_b.json()["matches"] == []

        # Map & export must contain 0 items of User A
        assert client_b.get("/api/map").json()["stats"]["total_active_notes"] == 0
        exp_b = client_b.get("/api/notes/export")
        assert exp_b.status_code == 200
        assert b"Quantum zebra" not in exp_b.content
