# Project -QA1226

A 100% private, local-first personal **"shared brain"** built to capture thoughts, quotes, podcast/video notes, and ideas with zero data loss and zero cloud AI API calls—and recall them later from fuzzy fragments using your locally running **Gemma 4** model via **Ollama**.

- **Interactive Showcase & Browser Sandbox (GitHub Pages):** [https://yaswanthkumarmallela01.github.io/Project-QA1226/](https://yaswanthkumarmallela01.github.io/Project-QA1226/)
- **90-Second Local Gemma 4 Walkthrough Video (Google Drive HD):** [Watch Demo Video](https://drive.google.com/file/d/1hvhEcJrl6Gd1HMrfEYLuhGuuD-9vtgS_/view?usp=sharing)
- **Author Links:** [LinkedIn](https://www.linkedin.com/in/yaswanthkumarmallela01/) · [GitHub](https://github.com/yaswanthkumarmallela01)

> **IMPORTANT DATA-SAFETY WARNING — DOCKER VOLUMES**
>
> **NEVER run `docker volume prune` or `docker system prune --volumes`!**
> Even though `qa1226_pgdata` is declared as an **external named volume** so `docker compose down -v` cannot delete it, Docker's global volume-prune commands can wipe unattached volumes. Automated encrypted offsite backups exist specifically because of this risk—keep `BACKUP_OFFSITE_DIR` configured and test restores monthly (see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)).

---

## Core Pillars & Privacy-First Design

1. **100% Local AI via Ollama + Gemma 4 (`gemma4:latest`)**: No API key required and zero note text leaves your laptop. Structured note extraction, living persona synthesis, Recall analytics/Q&A, and morning digest insights run locally against your Ollama daemon (`http://127.0.0.1:11434` / `http://host.docker.internal:11434` inside Docker).
2. **Real-Time Developer Pipeline Inspector**: Capture, Recall, and Profile Persona updates commit cleanly first and then stream live SSE telemetry—elapsed stopwatch, streamed token count, `tok/s` throughput, timestamped execution traces, and live Gemma 4 JSON output streaming (plus a pulsing live dot indicator on active nav tabs).
3. **Frictionless Capture, Podcast/Guest Extraction & Source Links (Issue #8)**: Writing box auto-focused on load; press `/` anywhere to focus it; `Enter` adds a newline; click **Save memory** to capture. Canonical source-type normalization (`Film -> movie` / `Novel -> book`), deterministic HTTP(S) `source_url` + podcast host/guest backfill (never dumping bare URLs into `source_title`), clickable source links on cards, and smart first-person auto-authoring that avoids claiming ownership over external podcasts/guests.
4. **Draft Protection & Save-First Durability**: Every keystroke mirrors to `localStorage` and clears **only** after PostgreSQL confirms commit. Raw note text + SHA-256 checksum + initial `NoteRevision` commit **before** any AI call. If Ollama is stopped or busy, the note stays safely saved as `"Details pending"` and retries automatically with exponential backoff.
5. **First-Person "About Me" Persona with Manual Approve/Skip (Issues #1 & #9)**: Synthesizes a read-only **first-person** (`"I / me / my"`) character portrait grounded across approved notes, with an immutable `PersonaRevision` audit trail. Newly captured notes present **`Update About Me`** and **`Skip`** buttons right after capture and in the Profile pending queue (skipped notes remain excluded from rebuilds), manual edits to `about_me` are blocked (`403`), and Recall grounds answers with the portrait.
6. **Dense HNSW Embeddings + Hybrid Retrieval + Query Intent Router (Issues #2 & #3)**:
   - **Auto-Detected Dense Neural Embeddings**: Automatically uses Ollama `nomic-embed-text:latest` (768-dim with asymmetric `search_document:` / `search_query:` prefixes and a partial `pgvector` HNSW ANN index), with zero-network `local-ngram-768` fallback if no Ollama embed model is pulled.
   - **Pre-Retrieval Intent Router (`Auto Router` / `Focused Top-6` / `Counting & SQL` / `Deep Reflection Map-Reduce`)**:
     - **Focused Top-6**: Expands RRF retrieval (dense vector + `tsvector` + `pg_trgm`) to Top-25 candidates and applies a Stage-2 multi-signal Reranker (`Top-25 -> Top-6`) with live per-match `vec`, `fts`, `trgm`, and `rerank` badges.
     - **Counting & SQL Analytics (Issue #11)**: Bypasses Top-6 truncation for counting/list queries (`"How many movies have I watched this year?"`), scanning uncapped SQL/entity matches across extended date windows (`"this year"`, `"last year"`, `"past N months"`, `"in YYYY"`), batch-verifying untagged notes with Gemma 4, separating **distinct titled items** from **total matching notes**, fixing singular/plural phrasing, never using bare URLs as titles, and displaying rich evidence cards (author, source, clickable URL, summary, date, topics).
     - **Deep Reflection (Map-Reduce)**: Retrieves up to 60 candidates for cross-vault themes and runs batched Gemma 4 Map summarization (`12` notes/batch) before final persona-grounded Reduce synthesis.
7. **Author-Divided Memory Map, Cursor-Stable Graphs, Revisions & Safe Trash (Issues #6 & #10)**: Defaults to a stationary **`By Author`** card-grouped layout with quick author chips and clickable memories, plus memoized, drift-free `react-force-graph-2d` canvas views (`Smart Overview`, `Topics Atlas`, `Full Network`, toggleable **`Topic Hubs`**, instant **`Find node...`** pan/zoom focus, chronological **`Growth Timeline`** scrubber & **Replay**, `pitch-black` OLED dark theme + light theme toggle), versioned SHA-256 `NoteRevision` history, and 30-day Trash purged only after verifying a recent encrypted backup.
8. **Offline RAG Evaluation Suite (Issue #4)**: 42-case golden evaluation dataset (`tests/evals/golden_rag_dataset.json`) spanning exact/fuzzy quotes, zero-lexical semantic paraphrases, timezone-aware date queries, author/source scope isolation, quantitative SQL counting, and hallucination traps—reporting `Recall@3`, `Recall@6`, `MRR`, `p50/p95` latency, citation faithfulness, and baseline Markdown diffs via `python scripts/eval_rag.py`.
9. **Ollama Health Chip, Pending AI Queue UI & Encrypted Drive Drop-Inbox (Issue #5)**: Live header chip & banner detect when Ollama is paused/offline, `NotesPage` provides a `Pending AI` filter plus 1-click **"Re-run Gemma 4"** queue retry (respecting `manual_overrides`), and `scripts/import_inbox.py` + startup/periodic sync ingests Scrypt + AES-256-GCM encrypted `.qa1226.enc` drop packets from `$BACKUP_OFFSITE_DIR/inbox/` with duplicate protection and original timestamps intact.
10. **Positive-Only Habit Stats & Morning Digest**: Tracks `"Days you've written: N"`, `"Memories: N"`, and `"This week: n"` with zero streak guilt. Optional 6:00 AM local morning digest via Gmail SMTP with catch-up delivery and one-click unsubscribe.
11. **CI Pipeline, Route Code Splitting & Multi-Tab Sync (Issue #7)**: GitHub Actions workflow ([ci.yml](.github/workflows/ci.yml)) enforcing `<500 kB` per-chunk frontend budgets, `pgvector/pgvector:pg17` Alembic migrations, full `pytest` + Playwright E2E, offline 42-case RAG evaluation gates, and multi-stage Docker builds; `React.lazy` + `Suspense` route code splitting; and cross-tab `BroadcastChannel` + PostgreSQL-reconciled SSE streams.

---

## Architecture

- **Frontend**: React 19 + Vite + TypeScript + Tailwind CSS v4 + `react-force-graph-2d` with route-level `React.lazy` code splitting (built and served by FastAPI from the same origin).
- **Backend**: Python FastAPI + SQLAlchemy 2 + Alembic + streaming `httpx` Ollama client (`OllamaProvider`, with optional `GoogleGenAIProvider` override) + APScheduler 3.x + `pwdlib` (Argon2id).
- **Local AI Runtime**: Ollama running locally with `gemma4:latest` (`POST /api/chat`, structured JSON schema streaming) + auto-detected dense `nomic-embed-text:latest` 768-dim neural embeddings (`search_document:` / `search_query:` prefixes via `POST /api/embed`) with deterministic zero-network `local-ngram-768` fallback.
- **Database**: PostgreSQL 17 (`pgvector/pgvector:pg17`) with `pgvector` partial HNSW index (`ix_note_chunks_embedding_hnsw_768`), `tsvector` (`'simple'`), and `pg_trgm` extensions (portable to any standard Postgres).
- **Backups**: `pg_dump --format=custom`, gzip-compressed, encrypted with **scrypt + AES-256-GCM**, immediately verified with `pg_restore --list` and a SHA-256 manifest, automatically refreshed every 5 minutes when new/edited data exists, and synced to `BACKUP_OFFSITE_DIR`.

---

## Prerequisites & Local Ollama Setup

1. Install **Docker Desktop** and **Python 3.12+**.
2. Install **Ollama** and make sure `gemma4:latest` and `nomic-embed-text:latest` are pulled and Ollama is running:
   ```bash
   ollama pull gemma4:latest
   ollama pull nomic-embed-text:latest
   ollama list          # verify both models appear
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
| `OLLAMA_EMBED_MODEL` | Leave blank to auto-detect `nomic-embed-text:latest` (falls back to `local-ngram-768` if unavailable) |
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
- `python scripts/eval_rag.py --retrieval-only --output reports/baseline.json` — Run the 42-case offline RAG evaluation benchmark against isolated `qa1226_test` (`--provider ollama` tests live local Gemma 4; `--compare baseline.json` prints metric diffs)
- `python scripts/import_inbox.py pack --email <you@domain> --text "..." --out "<offsite>/inbox/note.qa1226.enc"` / `python scripts/import_inbox.py ingest` — Pack or ingest Scrypt + AES-256-GCM encrypted mobile/Drive drop-inbox notes cleanly with deduplication and original capture timestamps
- `python scripts/reindex.py --embeddings-only` (add `--persona` to rebuild `About Me`, or `--force` for full re-extraction) — Resumable rebuild of chunk vectors (`nomic-embed-text:latest` / `local-ngram-768`), persona portraits, or metadata from raw text
- `python scripts/migrate.py` — Run Alembic migrations safely (takes a verified pre-migration backup first; blocks destructive migrations without explicit confirmation)
- `python scripts/send_test_email.py <you@gmail.com>` — Send a live test email via configured SMTP
- `python scripts/seed.py` — Seed ~20 demo notes for `demo@qa1226.local` (refuses to seed if real user accounts exist unless `--force` is passed)

---

## Limitations

- **Single-node local-first design**: Scheduled jobs (5-minute dirty backup check, 02:00 nightly backup, 6:00 AM morning digest, retry worker) run while the app is running, with automatic catch-up on startup.
- **Local LLM latency on laptop hardware**: `gemma4:latest` (~8B `Q4_K_M`) takes roughly 15–25s per extraction on typical laptops (`OLLAMA_THINK=false`), streamed live in the Capture Developer Inspector; capture commits raw text first in `<50ms` so you can navigate away anytime without losing data.
- **Indexed neural & analytics scaling**: Vector search uses a 768-dim partial HNSW ANN index (`vector_cosine_ops`) filtered by `user_id` and `embedding_model`, while quantitative queries route through uncapped SQL + entity aggregation (default batch scan cap `max_notes=500` per query).
