from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Database
    postgres_user: str = "qa1226"
    postgres_password: str = "qa1226_local_dev_password"
    postgres_db: str = "qa1226"
    database_url: str = "postgresql+psycopg://qa1226:qa1226_local_dev_password@127.0.0.1:5432/qa1226"

    # Local / AI Provider (defaults to 100% local Ollama + Gemma 4; zero external API calls)
    ai_provider: Literal["auto", "ollama", "gemini"] = "ollama"
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_chat_model: str = "gemma4:latest"
    ollama_embed_model: str = ""
    ollama_think: bool = False
    ollama_timeout_seconds: float = 180.0
    ollama_keep_alive: str = "10m"

    # Optional Cloud Gemini API (used only if AI_PROVIDER=gemini, or AI_PROVIDER=auto with key)
    gemini_api_key: str = ""
    gemini_chat_model: str = "gemini-3.5-flash"
    gemini_embed_model: str = "gemini-embedding-2"
    gemini_embed_dim: int = 768

    # SMTP
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_app_password: str = ""
    mail_from_name: str = "Project -QA1226"

    # App & Security
    app_base_url: str = "http://localhost:8000"
    secret_key: str = "dev_insecure_secret_change_me_before_real_use_0123456789abcdef"
    admin_email: str = ""
    app_env: Literal["development", "test", "production"] = "development"
    dev_otp_console: bool = True
    cron_secret: str = "dev_cron_secret_change_me"

    # Backups
    backup_dir: str = str(PROJECT_ROOT / "backups")
    backup_offsite_dir: str = ""
    backup_passphrase: str = ""
    backup_unencrypted_ok: bool = False
    backup_confirm_passphrase_saved: bool = False

    # Quotas & Limits
    daily_ai_call_cap: int = 200
    daily_digest_cap: int = 500
    max_note_chars: int = 10000

    # Frontend
    frontend_dist_dir: str = str(PROJECT_ROOT / "frontend" / "dist")

    # Docker helper fallback for host-run pg_dump/pg_restore
    docker_db_container: str = "qa1226_db"

    @model_validator(mode="after")
    def validate_safety_invariants(self) -> "Settings":
        if self.app_env == "production":
            if self.dev_otp_console:
                raise ValueError(
                    "SECURITY ERROR: DEV_OTP_CONSOLE=true is forbidden when APP_ENV=production."
                )
            if "dev_insecure_secret" in self.secret_key or len(self.secret_key) < 32:
                raise ValueError(
                    "SECURITY ERROR: SECRET_KEY must be at least 32 characters in production."
                )
        if self.gemini_embed_dim not in (128, 256, 512, 768, 1536, 3072) and not (
            128 <= self.gemini_embed_dim <= 3072
        ):
            raise ValueError("GEMINI_EMBED_DIM must be between 128 and 3072.")
        return self

    @property
    def backup_path(self) -> Path:
        p = Path(self.backup_dir)
        if not p.is_absolute():
            p = PROJECT_ROOT / p
        return p

    @property
    def offsite_path(self) -> Path | None:
        if not self.backup_offsite_dir.strip():
            return None
        p = Path(self.backup_offsite_dir.strip())
        if not p.is_absolute():
            p = PROJECT_ROOT / p
        return p

    @property
    def active_ai_provider(self) -> Literal["ollama", "gemini"]:
        if self.ai_provider == "gemini":
            return "gemini"
        if self.ai_provider == "auto" and self.gemini_api_key.strip():
            return "gemini"
        return "ollama"

    @property
    def active_chat_model(self) -> str:
        return self.ollama_chat_model if self.active_ai_provider == "ollama" else self.gemini_chat_model

    @property
    def active_embed_model(self) -> str:
        if self.active_ai_provider == "ollama":
            return self.ollama_embed_model.strip() or f"local-ngram-{self.gemini_embed_dim}"
        return self.gemini_embed_model

    @property
    def cookie_secure(self) -> bool:
        return self.app_base_url.lower().startswith("https://")


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
