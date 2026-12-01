# Backup and Restore Guide

Your notes are personal memories. Project -QA1226 treats **verified backups** as mandatory infrastructure rather than an afterthought.

---

## How Backups Work

- **Format**: Standard PostgreSQL `pg_dump --format=custom`, gzip-compressed, and encrypted using **scrypt** (`N=65536, r=8, p=1`) + **AES-256-GCM** (`QA1226B1` header).
- **Manifest**: Every backup writes a `.manifest.json` sidecar containing the backup timestamp, Alembic revision, SHA-256 file hash, per-table row counts, and SHA-256 digests of all notes and note revisions.
- **Automatic Verification**: Immediately after writing a backup, Project -QA1226 verifies the SHA-256 hash, decrypts & decompresses in memory/temp, and validates the archive table-of-contents via `pg_restore --list`. If verification fails, it retries once and emails `ADMIN_EMAIL`.
- **Schedule**:
  - **Nightly**: 02:00 local time.
  - **Startup catch-up**: Immediately on startup if the newest verified backup is older than 24 hours.
  - **Clean shutdown**: On app shutdown if the newest verified backup is older than 6 hours.
  - **Pre-migration**: Automatically before any Alembic migration runs (aborts migration if backup fails).
- **Retention**: Keeps **14 daily**, **8 weekly**, and **12 monthly** backups. Never deletes the newest verified backup, and refuses to prune if verification of the newest backup failed.

> **Save `BACKUP_PASSPHRASE` Outside `.env`!**
> Store a copy of `BACKUP_PASSPHRASE` in your password manager or on paper. If your drive dies and `.env` is gone, you cannot decrypt your offsite backups without it.

---

## Pointing `BACKUP_OFFSITE_DIR` at a Cloud-Synced Folder

To protect against hardware failure, theft, or accidental `docker volume prune`:

1. Install **Google Drive for Desktop**, **OneDrive**, or **Dropbox** on your computer.
2. Create a dedicated folder inside it, e.g.:
   - Windows OneDrive: `C:\Users\<you>\OneDrive\Project-QA1226-Backups`
   - Windows Google Drive: `G:\My Drive\Project-QA1226-Backups`
   - macOS iCloud / Drive: `~/Library/CloudStorage/GoogleDrive-.../My Drive/Project-QA1226-Backups`
3. Set `BACKUP_OFFSITE_DIR` in `.env` to that folder path.
4. If running the app inside `docker compose`, also add a bind mount to `docker-compose.yml` under `app.volumes`:
   ```yaml
   - "C:/Users/<you>/OneDrive/Project-QA1226-Backups:/app/offsite_backups"
   ```
   and set `BACKUP_OFFSITE_DIR=/app/offsite_backups` in container environment.
5. Run `python scripts/status.py` and verify `Offsite backup:` prints the folder path instead of a warning.

---

## Exact Backup & Verification Commands

Create a backup manually:
```bash
python scripts/backup.py
```

Verify the newest backup (or a specific file):
```bash
python scripts/verify_backup.py
python scripts/verify_backup.py backups/qa1226_manual_20261201_120000_ab12cd.dump.gz.enc
```

---

## Monthly Restore Drill (Recommended)

An untested backup is not a backup. Once a month, run a non-destructive restore into a fresh scratch database:

```bash
python scripts/restore.py backups/<latest-backup>.dump.gz.enc --to-new-db
```

This command:
1. Verifies the SHA-256 hash and decrypts the backup.
2. Creates a brand-new scratch database (`qa1226_restore_YYYYMMDD_HHMMSS_xxxx`).
3. Restores all tables, notes, revisions, trashed items, embeddings, and entities.
4. Prints a side-by-side table row count and SHA-256 digest comparison against the manifest, confirming `RESTORE VERIFIED: 100% row-count and checksum parity.`

*(You can drop the temporary scratch DB afterward via `psql` or `docker exec qa1226_db dropdb -U qa1226 qa1226_restore_...`.)*

---

## Disaster Recovery: If Your Computer Dies

1. On your new computer, install **Git**, **Docker Desktop**, and **Python 3.12+**.
2. Clone the repository and recreate `.env` from `.env.example` (enter your `GEMINI_API_KEY`, SMTP settings, and your saved `BACKUP_PASSPHRASE`).
3. Download your latest `.dump.gz.enc` and `.dump.gz.enc.manifest.json` from your cloud-synced folder into `./backups/`.
4. Run initial setup & start Postgres:
   ```bash
   python scripts/setup.py
   docker compose up -d db
   ```
5. Restore directly into the live database (explicit confirmation required; automatically saves a pre-restore safety snapshot first):
   ```bash
   python scripts/restore.py backups/<latest-backup>.dump.gz.enc --replace-live --confirm-replace-live
   ```
6. Verify integrity and start the app:
   ```bash
   python scripts/verify_data.py
   docker compose up -d --build
   ```
7. You can also download a portable **JSON + Markdown** archive anytime from the **Notes** page using **Export my data**.
