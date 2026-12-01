from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.deps import (
    CSRF_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    get_client_ip,
    get_current_session,
    require_csrf,
)
from app.models import User, UserSession
from app.services.auth import (
    SESSION_TTL_DAYS,
    AuthError,
    login_user,
    request_password_reset,
    resend_signup_otp,
    reset_password_with_otp,
    signup_user,
    verify_signup_otp,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class SignupRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=256)
    confirm_password: str = Field(min_length=8, max_length=256)
    timezone: str = Field(default="UTC", max_length=64)


class VerifyOtpRequest(BaseModel):
    email: EmailStr
    otp: str = Field(min_length=6, max_length=6)


class ResendOtpRequest(BaseModel):
    email: EmailStr


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    otp: str = Field(min_length=6, max_length=6)
    new_password: str = Field(min_length=8, max_length=256)
    confirm_password: str = Field(min_length=8, max_length=256)


def _set_auth_cookies(response: Response, raw_token: str, csrf_token: str) -> None:
    cfg = get_settings()
    max_age = SESSION_TTL_DAYS * 86400
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        secure=cfg.cookie_secure,
        max_age=max_age,
        path="/",
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        samesite="lax",
        secure=cfg.cookie_secure,
        max_age=max_age,
        path="/",
    )


def _clear_auth_cookies(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/")


@router.post("/signup", status_code=status.HTTP_201_CREATED)
def signup(payload: SignupRequest, request: Request, db: Session = Depends(get_db)):
    try:
        user = signup_user(
            db,
            email=str(payload.email),
            password=payload.password,
            confirm_password=payload.confirm_password,
            timezone_name=payload.timezone,
            client_ip=get_client_ip(request),
        )
        db.commit()
    except AuthError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {
        "message": "Verification code sent to your email. Please enter the 6-digit code within 10 minutes.",
        "email": user.email,
        "requires_verification": True,
    }


@router.post("/verify-otp")
def verify_otp(payload: VerifyOtpRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    try:
        user = verify_signup_otp(
            db,
            email=str(payload.email),
            otp_code=payload.otp,
            client_ip=get_client_ip(request),
        )
        from app.services.auth import create_session

        raw_token, sess = create_session(db, user)
        db.commit()
    except AuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})

    _set_auth_cookies(response, raw_token, sess.csrf_token)
    return {
        "message": "Email verified.",
        "csrf_token": sess.csrf_token,
        "user": {
            "id": str(user.id),
            "email": user.email,
            "name": user.name,
            "timezone": user.timezone,
        },
    }


@router.post("/resend-otp")
def resend_otp(payload: ResendOtpRequest, request: Request, db: Session = Depends(get_db)):
    try:
        resend_signup_otp(db, email=str(payload.email), client_ip=get_client_ip(request))
        db.commit()
    except AuthError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {"message": "If the account is pending verification, a new code has been sent."}


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    try:
        user, raw_token, sess = login_user(
            db,
            email=str(payload.email),
            password=payload.password,
            client_ip=get_client_ip(request),
        )
        db.commit()
    except AuthError as exc:
        db.commit()  # persist rate-limit events
        raise HTTPException(
            status_code=exc.status_code,
            detail={"message": exc.message, "code": exc.code, "can_resend": exc.code == "EMAIL_UNVERIFIED"},
        )

    _set_auth_cookies(response, raw_token, sess.csrf_token)
    return {
        "csrf_token": sess.csrf_token,
        "user": {
            "id": str(user.id),
            "email": user.email,
            "name": user.name,
            "timezone": user.timezone,
        },
    }


@router.post("/logout")
def logout(
    response: Response,
    auth_ctx: tuple[User, UserSession] = Depends(get_current_session),
    _csrf_user: User = Depends(require_csrf),
    db: Session = Depends(get_db),
):
    _, sess = auth_ctx
    db.execute(delete(UserSession).where(UserSession.id == sess.id))
    db.commit()
    _clear_auth_cookies(response)
    return {"message": "Logged out."}


@router.post("/forgot-password")
def forgot_password(payload: ForgotPasswordRequest, request: Request, db: Session = Depends(get_db)):
    try:
        request_password_reset(db, email=str(payload.email), client_ip=get_client_ip(request))
        db.commit()
    except AuthError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    return {"message": "If an account exists for that email, a 6-digit reset code has been sent."}


@router.post("/reset-password")
def reset_password(payload: ResetPasswordRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    try:
        reset_password_with_otp(
            db,
            email=str(payload.email),
            otp_code=payload.otp,
            new_password=payload.new_password,
            confirm_password=payload.confirm_password,
            client_ip=get_client_ip(request),
        )
        db.commit()
    except AuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "code": exc.code})
    _clear_auth_cookies(response)
    return {"message": "Password updated. Please sign in with your new password."}


@router.get("/me")
def get_me(auth_ctx: tuple[User, UserSession] = Depends(get_current_session)):
    user, sess = auth_ctx
    return {
        "csrf_token": sess.csrf_token,
        "user": {
            "id": str(user.id),
            "email": user.email,
            "name": user.name,
            "about_me": user.about_me,
            "social_links": user.social_links,
            "timezone": user.timezone,
            "digest_unsubscribed": user.digest_unsubscribed,
            "created_at": user.created_at.isoformat(),
        },
    }
