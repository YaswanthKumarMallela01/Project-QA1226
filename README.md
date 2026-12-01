# Project -QA1226

A calm, local-first personal **"shared brain"** built to capture thoughts, quotes, podcast/video notes, and ideas with zero data loss—and recall them later from fuzzy fragments.

> **IMPORTANT DATA-SAFETY WARNING — DOCKER VOLUMES**
>
> **NEVER run `docker volume prune` or `docker system prune --volumes`!**
> Even though `qa1226_pgdata` is declared as an **external named volume** so `docker compose down -v` cannot delete it, Docker's global volume-prune commands can wipe unattached volumes. Automated encrypted offsite backups exist specifically because of this risk—keep `BACKUP_OFFSITE_DIR` configured and test restores monthly (see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)).

---

## Core Pillars & Habit-Friendly Design

1. **Frictionless Capture**: Writing box auto-focused on load; press `/` anywhere to focus it; `Enter` adds a newline; click **Save memory** to capture (plus optional manual metadata fields with autocomplete from existing registered authors, titles, sources, and topics).
2. **Draft Protection**: Every keystroke mirrors to `localStorage` and clears **only** after the server confirms database commit. Network/server failures keep your draft intact and retry automatically (`"Not saved yet - retrying"`).
3. **Save-First Durability**: Raw note text + SHA-256 checksum + initial revision commit to PostgreSQL **before** any Gemini call. If Gemini is down or rate-limited, your note stays safely saved as `"Details pending"` and retries automatically with exponential backoff.
4. **Hybrid Recall Chat**: Combines `pgvector` cosine similarity, PostgreSQL `tsvector` (`'simple'` config for multilingual text), and `pg_trgm` fuzzy word similarity merged with Reciprocal Rank Fusion (RRF). Includes timezone-aware date filters (`"last Tuesday"`, `"in October"`), strict grounding (never invents authors/sources/dates), and an optional `"Allow general knowledge"` toggle (default OFF).
5. **Memory Map**: Interactive `react-force-graph-2d` graph showing Sources, Authors/Speakers, and Important/Pinned notes (`importance >= 4` or pinned), capped around 60 visible nodes with calm cluster collapsing and author/source/topic/date filters.
6. **Revisions & Safe Trash**: Every edit creates a versioned revision with SHA-256 checksum and optimistic concurrency (`version`). Notes are never hard-deleted directly—Trash keeps deleted notes for 30 days and only purges after confirming a recent verified backup exists.
7. **Positive-Only Habit Stats**: Tracks `"Days you've written: N"`, `"Memories: N"`, and `"This week: n"`—no streaks, no broken-chain guilt, no missed-day warnings.
8. **Morning Digest (6:00 AM Local)**: Resurfaces one stored memory with a grounded connection and reflection prompt via Gmail SMTP, with catch-up delivery (6:00 AM–12:00 PM local) and one-click unsubscribe.

*Privacy note: Notes are processed by Google's Gemini API for embeddings and structured summaries.*

---

## Architecture

- **Frontend**: React + Vite + TypeScript + Tailwind CSS v4 + `react-force-graph-2d` (built and served by FastAPI from the same origin).
- **Backend**: Python FastAPI + SQLAlchemy 2 + Alembic + `google-genai` SDK + APScheduler 3.x + `pwdlib` (Argon2id).
- **Database**: Plain PostgreSQL 17 (`pgvector/pgvector:pg17`) with `pgvector` and `pg_trgm` extensions (no vendor lock-in).
- **Backups**: `pg_dump --format=custom`, gzip-compressed, encrypted with **scrypt + AES-256-GCM**, immediately verified with `pg_restore --list` and a SHA-256 manifest, copied to `BACKUP_OFFSITE_DIR`.

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` (or run `python scripts/setup.py`, which generates strong random secrets automatically):

| Variable | Description |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Local Postgres credentials |
| `DATABASE_URL` | SQLAlchemy Postgres URL (`postgresql+psycopg://...`) |
| `GEMINI_API_KEY` | Google AI Studio / Gemini API key |
| `GEMINI_CHAT_MODEL` | Default `gemini-3.5-flash` (with automatic fallback to `gemini-3.6-flash` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` on 404/503) |
| `GEMINI_EMBED_MODEL` | Default `gemini-embedding-2` |
| `GEMINI_EMBED_DIM` | Output dimensionality (default `768`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_APP_PASSWORD` | Gmail SMTP host (`smtp.gmail.com:587`) and 16-char App Password |
| `MAIL_FROM_NAME` | Sender display name (`Project -QA1226`) |
| `APP_BASE_URL` | Base URL (`http://localhost:8000` locally) |
| `SECRET_KEY` | Random 64-char hex secret for HMAC OTPs & unsubscribe tokens |
| `ADMIN_EMAIL` | Receives alerts if backup verification fails or backups are >48h stale |
| `BACKUP_DIR` | Local backup folder (`./backups`) |
| `BACKUP_OFFSITE_DIR` | Cloud-synced folder (e.g., Google Drive / OneDrive path) |
| `BACKUP_PASSPHRASE` | Strong passphrase for AES-256-GCM backup encryption (**save outside `.env`!**) |
| `APP_ENV` | `development`, `test`, or `production` |
| `DEV_OTP_CONSOLE` | `true` prints OTPs to console in `development` (refused in `production`) |
| `CRON_SECRET` | Secret header for `POST /internal/cron/tick` |

---

## Quick Start (First Run)

1. **Create external volume & `.env`** (save your generated `BACKUP_PASSPHRASE` outside `.env`!):
   ```bash
   python scripts/setup.py
   ```
2. **Start PostgreSQL & app (single command)**:
   ```bash
   docker compose up -d --build
   ```
   The app will be available at `http://localhost:8000`.
3. **Stopping to Save Laptop Battery & Starting Again Later**:
   - **Stop containers cleanly** (keeps your external Postgres volume `qa1226_pgdata` untouched):
     ```bash
     docker compose stop
     ```
     *(You can also quit Docker Desktop from the Windows system tray icon to stop background VM CPU/battery usage completely.)*
   - **Start everything back up later**:
     ```bash
     docker compose start
     ```
     *(Or `docker compose up -d` if containers were removed; startup automatically catches up on any missed backups and digests.)*
4. **Optional — Development Mode with Hot Reload**:
   - Terminal 1 (DB): `docker compose up -d db`
   - Terminal 2 (API): `cd backend && ..\.venv\Scripts\uvicorn app.main:app --reload --port 8000` (or `.venv/bin/uvicorn` on Linux/macOS)
   - Terminal 3 (UI): `cd frontend && npm run dev` (proxies `/api` to `http://127.0.0.1:8000`)

---

## Daily Operations & Scripts

- `python scripts/status.py` (or `make status`) — DB health, last verified backup time, offsite status, note counts, pending enrichments
- `python scripts/backup.py` (or `make backup`) — Create & immediately verify an encrypted backup
- `python scripts/verify_backup.py` (or `make verify-backup`) — Decrypt and verify the latest backup against its manifest
- `python scripts/restore.py <backup-file> --to-new-db` — Restore into a fresh scratch DB and verify row counts & checksums
- `python scripts/verify_data.py` (or `make verify-data`) — Check SHA-256 checksums, orphan entities, and missing embeddings
- `python scripts/reindex.py` (or `make reindex`) — Resumable, rate-limit-aware rebuild of embeddings, metadata, and graph from raw text
- `python scripts/migrate.py` — Run Alembic migrations safely (takes a verified pre-migration backup first; blocks destructive migrations without explicit confirmation)
- `python scripts/send_test_email.py <you@gmail.com>` — Send a live test email via configured SMTP
- `python scripts/seed.py` — Seed ~20 demo notes for `demo@qa1226.local` (refuses to seed if real user accounts exist unless `--force` is passed)

---

## Limitations

- **Single-node local-first design**: Scheduled jobs (02:00 backups, 6:00 AM morning digest, retry worker) run while the app is running, with automatic catch-up on startup when your computer wakes back up.
- **Exact vector search**: Filtered by `user_id`, fast and exact up to tens of thousands of personal notes; at massive multi-user scale, switch `NoteChunk.embedding` to fixed dimensions and add an HNSW index.
- **External AI dependency**: Requires `GEMINI_API_KEY` for embeddings, extraction, and LLM recall summaries; raw note capture and lexical/trigram recall continue working even during Gemini outages.
