# Project -QA1226

A 100% private, local-first personal **"shared brain"** built to capture thoughts, quotes, podcast/video notes, and ideas with zero data loss and zero cloud AI API calls—and recall them later from fuzzy fragments using your locally running **Gemma 4** model via **Ollama**.

> **IMPORTANT DATA-SAFETY WARNING — DOCKER VOLUMES**
>
> **NEVER run `docker volume prune` or `docker system prune --volumes`!**
> Even though `qa1226_pgdata` is declared as an **external named volume** so `docker compose down -v` cannot delete it, Docker's global volume-prune commands can wipe unattached volumes. Automated encrypted offsite backups exist specifically because of this risk—keep `BACKUP_OFFSITE_DIR` configured and test restores monthly (see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)).

---

## Core Pillars & Privacy-First Design

1. **100% Local AI via Ollama + Gemma 4 (`gemma4:latest`)**: No API key required and zero note text leaves your laptop. Structured note extraction, Recall Q&A synthesis, and morning digest insights run locally against your Ollama daemon (`http://127.0.0.1:11434` / `http://host.docker.internal:11434` inside Docker).
2. **Real-Time Developer Pipeline Inspector**: On capture, the raw note commits to PostgreSQL immediately, then streams live SSE telemetry—elapsed stopwatch, streamed token count, `tok/s` throughput, timestamped `[postgres]`/`[chunker]`/`[vector]`/`[ollama]`/`[graph]` execution traces, and live Gemma 4 JSON output streaming.
3. **Frictionless Capture**: Writing box auto-focused on load; press `/` anywhere to focus it; `Enter` adds a newline; click **Save memory** to capture (plus optional manual metadata fields with autocomplete from registered authors, titles, sources, and topics, and automatic first-person self-authoring for `"I / my"` thoughts).
4. **Draft Protection & Save-First Durability**: Every keystroke mirrors to `localStorage` and clears **only** after PostgreSQL confirms commit. Raw note text + SHA-256 checksum + initial `NoteRevision` commit **before** any AI call. If Ollama is stopped or busy, the note stays safely saved as `"Details pending"` and retries automatically with exponential backoff.
5. **Hybrid Recall Chat + Account Search History**: Combines L2-normalized local vector embeddings (`local-ngram-768` by default, or any Ollama embedding model if pulled), PostgreSQL `tsvector` (`'simple'` config), and `pg_trgm` fuzzy similarity via Reciprocal Rank Fusion (RRF). Synthesized multi-paragraph answers cite human-readable note titles, support timezone-aware date filtering (`"last Tuesday"`, `"in October"`), author/note scoping, and persist your Search History per account in PostgreSQL until you remove entries manually.
6. **Memory Map & Light/Dark Theme**: Interactive `react-force-graph-2d` graph showing Sources, Authors/Speakers, and Important/Pinned notes (`importance >= 4` or pinned), plus a persisted Light/Dark mode toggle across the entire UI.
7. **Revisions & Safe Trash**: Every edit creates a versioned SHA-256 revision with optimistic concurrency (`version`). Deleted notes move to Trash for 30 days and purge only after confirming a recent verified backup exists.
8. **Positive-Only Habit Stats & Morning Digest**: Tracks `"Days you've written: N"`, `"Memories: N"`, and `"This week: n"` with zero streak guilt. Optional 6:00 AM local morning digest via Gmail SMTP with catch-up delivery and one-click unsubscribe.

---

## Architecture

- **Frontend**: React 19 + Vite + TypeScript + Tailwind CSS v4 + `react-force-graph-2d` (built and served by FastAPI from the same origin).
- **Backend**: Python FastAPI + SQLAlchemy 2 + Alembic + streaming `httpx` Ollama client (`OllamaProvider`, with optional `GoogleGenAIProvider` override) + APScheduler 3.x + `pwdlib` (Argon2id).
- **Local AI Runtime**: Ollama running locally with `gemma4:latest` (`POST /api/chat`, structured JSON schema streaming) + deterministic zero-network `local-ngram-768` signed projection embeddings (`compute_local_ngram_embedding`), or optional Ollama embedding models (`nomic-embed-text`, `embeddinggemma`, etc.) via `OLLAMA_EMBED_MODEL`.
- **Database**: Plain PostgreSQL 17 (`pgvector/pgvector:pg17`) with `pgvector` and `pg_trgm` extensions (portable to any standard Postgres).
- **Backups**: `pg_dump --format=custom`, gzip-compressed, encrypted with **scrypt + AES-256-GCM**, immediately verified with `pg_restore --list` and a SHA-256 manifest, automatically refreshed every 5 minutes when new/edited data exists, and synced to `BACKUP_OFFSITE_DIR`.

---

## Prerequisites & Local Ollama Setup

1. Install **Docker Desktop** and **Python 3.12+**.
2. Install **Ollama** and make sure `gemma4:latest` is pulled and Ollama is running:
   ```bash
   ollama list          # verify gemma4:latest appears
   ollama serve         # (or start Ollama app on Windows/macOS; API listens on port 11434)
   ```
   *(Docker's `app` container automatically connects to host Ollama via `http://host.docker.internal:11434`.)*

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` (or run `python scripts/setup.py`, which generates strong random secrets automatically):

| Variable | Description |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Local Postgres credentials |
| `DATABASE_URL` | SQLAlchemy Postgres URL (`postgresql+psycopg://...`) |
| `AI_PROVIDER` | `ollama` (default, 100% local privacy), `auto`, or `gemini` |
| `OLLAMA_BASE_URL` | Host Ollama URL (`http://127.0.0.1:11434` for local dev scripts) |
| `OLLAMA_DOCKER_URL` | Container-to-host Ollama URL (`http://host.docker.internal:11434`) |
| `OLLAMA_CHAT_MODEL` | Default `gemma4:latest` |
| `OLLAMA_EMBED_MODEL` | Optional Ollama embed model (leave blank for built-in zero-network `local-ngram-768`) |
| `OLLAMA_THINK` | `false` (default, faster structured JSON) or `true` (stream Gemma 4 reasoning tokens) |
| `OLLAMA_TIMEOUT_SECONDS` | Inference timeout in seconds (default `180`) |
| `GEMINI_EMBED_DIM` | Vector dimensionality (default `768`) |
| `GEMINI_API_KEY` | Optional — leave blank (`GEMINI_API_KEY=`) for 100% local privacy |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_APP_PASSWORD` | Gmail SMTP host (`smtp.gmail.com:587`) and 16-char App Password |
| `MAIL_FROM_NAME` | Sender display name (`Project -QA1226`) |
| `APP_BASE_URL` | Base URL (`http://localhost:8000` locally) |
| `SECRET_KEY` | Random 64-char hex secret for HMAC OTPs & unsubscribe tokens |
| `ADMIN_EMAIL` | Receives alerts if backup verification fails or backups are >48h stale |
| `BACKUP_DIR` | Local backup folder (`./backups`) |
| `BACKUP_OFFSITE_DIR` | Offsite folder path (see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) for Google Drive setup) |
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
2. **Ensure Ollama is running on your laptop** (`ollama list` shows `gemma4:latest`).
3. **Start PostgreSQL & app (single command)**:
   ```bash
   docker compose up -d --build
   ```
   The app will be available at `http://localhost:8000`.
4. **Stopping to Save Laptop Battery & Starting Again Later**:
   - **Sync & stop containers cleanly** (keeps your external Postgres volume `qa1226_pgdata` untouched):
     ```bash
     python scripts/sync_offsite.py
     docker compose stop
     ```
     *(You can also quit Docker Desktop from the tray icon to stop background VM CPU/battery usage.)*
   - **Start everything back up later**:
     ```bash
     docker compose start
     ```
     *(Startup automatically catches up on missed backups, pending AI retries, and daily digests.)*
5. **Optional — Development Mode with Hot Reload**:
   - Terminal 1 (DB): `docker compose up -d db`
   - Terminal 2 (API): `cd backend && ..\.venv\Scripts\uvicorn app.main:app --reload --port 8000` (or `.venv/bin/uvicorn` on Linux/macOS)
   - Terminal 3 (UI): `cd frontend && npm run dev` (proxies `/api` to `http://127.0.0.1:8000`)

---

## Daily Operations & Scripts

- `python scripts/status.py` (or `make status`) — DB health, active AI provider/models, last verified backup time, offsite status, note counts
- `python scripts/backup.py` (or `make backup`) — Create & immediately verify an encrypted backup
- `python scripts/sync_offsite.py` (or `make sync-offsite`) — Mirror verified local backups into `BACKUP_OFFSITE_DIR` (e.g. Google Drive `G:\My Drive\...`) with SHA-256 verification
- `python scripts/verify_backup.py` (or `make verify-backup`) — Decrypt and verify the latest backup against its manifest
- `python scripts/restore.py <backup-file> --to-new-db` — Restore into a fresh scratch DB and verify row counts & checksums
- `python scripts/verify_data.py` (or `make verify-data`) — Check SHA-256 checksums, orphan entities, and missing embeddings
- `python scripts/reindex.py --embeddings-only` (or `python scripts/reindex.py --force`) — Resumable rebuild of chunk vectors (`local-ngram-768` / Ollama embed) or full metadata re-extraction from raw text
- `python scripts/migrate.py` — Run Alembic migrations safely (takes a verified pre-migration backup first; blocks destructive migrations without explicit confirmation)
- `python scripts/send_test_email.py <you@gmail.com>` — Send a live test email via configured SMTP
- `python scripts/seed.py` — Seed ~20 demo notes for `demo@qa1226.local` (refuses to seed if real user accounts exist unless `--force` is passed)

---

## Limitations

- **Single-node local-first design**: Scheduled jobs (5-minute dirty backup check, 02:00 nightly backup, 6:00 AM morning digest, retry worker) run while the app is running, with automatic catch-up on startup.
- **Local LLM latency on laptop hardware**: `gemma4:latest` (~8B `Q4_K_M`) takes roughly 15–25s per extraction on typical laptops (`OLLAMA_THINK=false`), streamed live in the Capture Developer Inspector; capture commits raw text first in `<50ms` so you can navigate away anytime without losing data.
- **Exact vector search**: Filtered by `user_id` and `embedding_model`, fast and exact up to tens of thousands of personal notes.
