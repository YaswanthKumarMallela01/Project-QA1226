from __future__ import annotations

import os
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def ensure_external_volume() -> None:
    docker = shutil.which("docker")
    if not docker:
        raise RuntimeError("Docker CLI not found on PATH.")
    inspect = subprocess.run(
        [docker, "volume", "inspect", "qa1226_pgdata"],
        capture_output=True,
        check=False,
    )
    if inspect.returncode == 0:
        print("[setup] External Docker volume 'qa1226_pgdata' already exists (safe).")
        return
    res = subprocess.run(
        [docker, "volume", "create", "qa1226_pgdata"],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Failed creating external volume qa1226_pgdata: {res.stderr}")
    print("[setup] Created external Docker volume 'qa1226_pgdata'.")


def _read_env_dict(env_path: Path) -> dict[str, str]:
    data: dict[str, str] = {}
    if not env_path.exists():
        return data
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        data[k.strip()] = v.strip()
    return data


def _update_env_value(env_path: Path, key: str, value: str) -> None:
    lines = env_path.read_text(encoding="utf-8").splitlines()
    replaced = False
    out: list[str] = []
    for line in lines:
        if line.strip().startswith(f"{key}="):
            out.append(f"{key}={value}")
            replaced = True
        else:
            out.append(line)
    if not replaced:
        out.append(f"{key}={value}")
    env_path.write_text("\n".join(out) + "\n", encoding="utf-8")


def main() -> int:
    non_interactive = "--non-interactive" in sys.argv
    confirm_saved_flag = "--confirm-passphrase-saved" in sys.argv
    env_path = PROJECT_ROOT / ".env"
    example_path = PROJECT_ROOT / ".env.example"

    if not env_path.exists():
        shutil.copyfile(example_path, env_path)
        pg_pass = secrets.token_urlsafe(18)
        secret_key = secrets.token_hex(32)
        cron_secret = secrets.token_hex(24)
        backup_pass = secrets.token_urlsafe(24)
        _update_env_value(env_path, "POSTGRES_PASSWORD", pg_pass)
        _update_env_value(
            env_path,
            "DATABASE_URL",
            f"postgresql+psycopg://qa1226:{pg_pass}@127.0.0.1:5432/qa1226",
        )
        _update_env_value(env_path, "SECRET_KEY", secret_key)
        _update_env_value(env_path, "CRON_SECRET", cron_secret)
        _update_env_value(env_path, "BACKUP_PASSPHRASE", backup_pass)
        print("[setup] Created .env from .env.example with fresh generated secrets.")
        print(f"[setup] Generated BACKUP_PASSPHRASE: {backup_pass}")
        print("[setup] IMPORTANT: Save BACKUP_PASSPHRASE in a password manager or printed note OUTSIDE .env!")
    else:
        print("[setup] Using existing .env")

    env_map = _read_env_dict(env_path)
    unencrypted_ok = env_map.get("BACKUP_UNENCRYPTED_OK", "false").lower() == "true"
    passphrase_saved = env_map.get("BACKUP_CONFIRM_PASSPHRASE_SAVED", "false").lower() == "true"
    passphrase = env_map.get("BACKUP_PASSPHRASE", "")

    if not passphrase and not unencrypted_ok:
        print("[setup] ERROR: BACKUP_PASSPHRASE is empty and BACKUP_UNENCRYPTED_OK is false.")
        return 1

    if passphrase and not passphrase_saved:
        if confirm_saved_flag:
            _update_env_value(env_path, "BACKUP_CONFIRM_PASSPHRASE_SAVED", "true")
            print("[setup] Recorded BACKUP_CONFIRM_PASSPHRASE_SAVED=true.")
        elif non_interactive:
            print(
                "[setup] ERROR: First setup requires confirming BACKUP_PASSPHRASE is saved outside .env "
                "(pass --confirm-passphrase-saved or set BACKUP_CONFIRM_PASSPHRASE_SAVED=true)."
            )
            return 1
        else:
            print("\n=== BACKUP PASSPHRASE SAFETY CHECK ===")
            print("Your backups are encrypted with BACKUP_PASSPHRASE.")
            print("If your computer fails and .env is lost, you CANNOT decrypt backups without it.")
            answer = input("Type 'I SAVED IT' to confirm you stored BACKUP_PASSPHRASE outside .env: ").strip()
            if answer != "I SAVED IT":
                print("[setup] Setup aborted until passphrase backup is confirmed.")
                return 1
            _update_env_value(env_path, "BACKUP_CONFIRM_PASSPHRASE_SAVED", "true")

    ensure_external_volume()
    backups_dir = PROJECT_ROOT / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    print(f"[setup] Backup directory ready: {backups_dir}")
    if not env_map.get("BACKUP_OFFSITE_DIR"):
        print(
            "[setup] WARNING: BACKUP_OFFSITE_DIR is unset. Point it to your Google Drive / OneDrive synced folder in .env."
        )
    print("[setup] Complete! Next: start DB (`docker compose up -d db`) and run `python scripts/migrate.py`.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
