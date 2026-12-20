<div align="center">

<img src="frontend/public/favicon.svg" alt="Project -QA1226 logo" width="68" height="68" />

# Project -QA1226

**A 100% private, local-first personal memory vault & hybrid RAG assistant.**  
Capture thoughts, quotes, podcasts, and ideas with zero data loss and zero cloud AI API calls — powered locally by **Gemma 4** via **Ollama** and **PostgreSQL 17 + pgvector**.

<p align="center">
  <a href="https://yaswanthkumarmallela01.github.io/Project-QA1226/"><strong>Live Interactive Showcase</strong></a>
  &nbsp;·&nbsp;
  <a href="https://drive.google.com/file/d/1hvhEcJrl6Gd1HMrfEYLuhGuuD-9vtgS_/view?usp=sharing"><strong>Watch 90s Demo Video</strong></a>
  &nbsp;·&nbsp;
  <a href="#-quick-start"><strong>Quick Start</strong></a>
  &nbsp;·&nbsp;
  <a href="#-architecture"><strong>Architecture</strong></a>
  &nbsp;·&nbsp;
  <a href="BACKUP_AND_RESTORE.md"><strong>Backups</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Privacy-100%25%20Local%20AI-FF2E63?style=flat-square" alt="100% Local AI" />
  <img src="https://img.shields.io/badge/LLM-Gemma%204%20(Ollama)-111827?style=flat-square" alt="Gemma 4 via Ollama" />
  <img src="https://img.shields.io/badge/Backend-FastAPI%20%2B%20SQLAlchemy%202-009688?style=flat-square" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-3178C6?style=flat-square" alt="React 19 + TypeScript" />
  <img src="https://img.shields.io/badge/DB-PostgreSQL%2017%20%2B%20pgvector-336791?style=flat-square" alt="PostgreSQL 17 + pgvector" />
  <img src="https://img.shields.io/badge/Backups-AES--256--GCM-0F766E?style=flat-square" alt="Encrypted Backups" />
</p>

</div>

---

> [!CAUTION]
> **Never run `docker volume prune` or `docker system prune --volumes`!**  
> `qa1226_pgdata` is declared as an **external named volume** so `docker compose down -v` cannot delete it, but global volume-prune commands can still wipe unattached volumes. Keep `BACKUP_OFFSITE_DIR` configured and test restores monthly — see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

---

## ✨ Why Project -QA1226?

Most AI note apps send your private thoughts to third-party cloud APIs, lose context behind tiny Top-K limits, or mix up someone else's quote with your own voice.

| Capability | Cloud AI Note Apps | Basic Local RAG | Project -QA1226 |
| --- | :---: | :---: | :---: |
| Private notes stay on your laptop | ❌ Sent to API | ✅ Local | ✅ **100% Local (`ollama`)** |
| Save-first durability + SHA-256 history | ⚠️ Varies | ❌ Often lost on AI error | ✅ **Commits in `<50ms` before AI** |
| Accurate counting (`"How many movies?"`) | ❌ Top-K bias | ❌ Top-K bias | ✅ **Uncapped SQL + Entity Analytics** |
| Separates podcast guests from you | ❌ Generic | ❌ Generic | ✅ **Smart attribution + clickable URLs** |
| Personal voice memory (`About Me`) | ❌ Static bio | ❌ None | ✅ **Plain-English first-person + Approve/Skip** |
| Verified encrypted backups | 🔒 Vendor lock-in | ❌ Manual | ✅ **Scrypt + AES-256-GCM + `pg_restore` check** |

---

## 🚀 Key Features

| Area | What It Does |
| --- | --- |
| **Frictionless Capture & Smart Extraction** | Press `/` anywhere to write, `Enter` for newlines, and click **Save memory**. Automatically extracts titles, summaries, topics, tags, canonical media types (`Film → movie`, `Novel → book`), podcast guests/hosts, and clickable HTTP(S) `source_url` links without falsely tagging you as the author of someone else's podcast or book. |
| **Real-Time Developer Pipeline Inspector** | Capture, Recall, and Profile Persona runs stream live Server-Sent Events (SSE): elapsed stopwatch, token count, `tok/s` speed, timestamped execution trace, live Gemma 4 JSON output stream, and pulsing active-tab indicators. |
| **Save-First Durability & Draft Protection** | Every keystroke mirrors to `localStorage` and clears **only** after PostgreSQL confirms commit. Raw text, SHA-256 checksum, and an initial `NoteRevision` commit before any AI call; if Ollama is paused or offline, notes stay safely saved as `"Details pending"` and retry automatically. |
| **Simple First-Person `About Me` (Approve / Skip / All)** | Builds a read-only, easy-to-read **About Me** in plain everyday English (first-person voice with **your name included naturally**, media habits, and varied sentence openings). Approve notes one by one with **`Update About Me`** / **`Skip`**, or click **`Update All Pending (N)`** to merge every waiting note into your existing `About Me` at once without losing earlier details. |
| **Decision Maker (Digital-Twin Reaction Coach)** | Dedicated tab for *"how would I react?"* situations. Checks your **About Me** + up to 12 keyword/hybrid matched notes, asks **2–4 quick plain-English clarifying questions** (with tappable quick-answer chips or skip), re-scans notes with your answers, and returns a deep instinct prediction, 3–4 practical reaction options (with sample words to say), a trap to watch out for, a small next step, and cited notes — grounded heavily in your whole vault, not just your quick answers. |
| **Hybrid Neural Search + Intent Router** | Auto-detects local `nomic-embed-text:latest` (768-dim asymmetric `search_document:` / `search_query:` prefixes + partial `pgvector` HNSW index) with deterministic `local-ngram-768` fallback. **Auto Router** picks between **Focused Top-6** (RRF Top-25 → Stage-2 Reranker), **Counting & SQL Analytics** (uncapped scans, accurate singular/plural grammar, structured cards with `Open link` & `View note`), and **Deep Reflection (Map-Reduce)** across up to 60 notes. |
| **Author-Divided Memory Map** | Defaults to a calm, stationary **`By Author`** card layout with author filter chips and clickable memories — plus drift-free `react-force-graph-2d` canvas views (`Smart Overview`, `Topics Atlas`, `Full Network`, **`Topic Hubs`**, **`Find node...`**, and **`Growth Timeline`** replay) with OLED **pitch-black dark mode** and light mode. |
| **Revisions, Safe Trash & Offline Queue** | Full SHA-256 `NoteRevision` history, 30-day Trash purged only after verifying a fresh encrypted backup, live Ollama health chip, `Pending AI` queue filter with 1-click **"Re-run Gemma 4"**, and encrypted mobile/Drive drop-inbox ingestion (`scripts/import_inbox.py`). |
| **Offline 42-Case RAG Eval Suite** | Benchmarks `Recall@3`, `Recall@6`, `MRR`, `p50/p95` latency, citation faithfulness, and metric diffs via `scripts/eval_rag.py` against `tests/evals/golden_rag_dataset.json` (zero-lexical paraphrases, date windows, scope isolation, SQL counts, and hallucination traps). |
| **Positive Habit Stats & Morning Digest** | Gentle progress counters (`Days you've written`, `Memories`, `This week`) with zero streak guilt, plus an optional 6:00 AM local morning digest via Gmail SMTP with catch-up delivery and one-click unsubscribe. |

---

## 🏗 Architecture

```mermaid
flowchart LR
    U["Web App<br/>(React 19 + Vite + TS)"] -->|"Save / Recall / SSE"| API["FastAPI Backend<br/>(SQLAlchemy 2 + APScheduler)"]
    API -->|"1. Save Raw + SHA-256"| DB[("PostgreSQL 17<br/>pgvector HNSW · tsvector · pg_trgm")]
    API -->|"2. Streamed Local AI"| OLL["Ollama Runtime<br/>gemma4:latest · nomic-embed-text:latest"]
    OLL -->|"JSON Metadata · Embeddings · Answers"| API
    API -->|"Intent Router"| R1["Focused Top-6<br/>(RRF Top-25 + Reranker)"]
    API -->|"Intent Router"| R2["Counting & SQL Analytics<br/>(Uncapped + Batch Verify)"]
    API -->|"Intent Router"| R3["Deep Reflection<br/>(Map-Reduce up to 60)"]
    DB -->|"Every 5m / Nightly"| BK["Encrypted Offsite Backups<br/>(scrypt + AES-256-GCM + pg_restore)"]
```

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19, Vite, TypeScript, Tailwind CSS v4, `react-force-graph-2d`, route-level `React.lazy` code splitting (`<500 kB` chunks), cross-tab `BroadcastChannel` sync, matching SVG brand favicon |
| **Backend** | Python 3.12+, FastAPI, SQLAlchemy 2, Alembic, streaming `httpx`, APScheduler 3.x, `pwdlib` (Argon2id) |
| **Local AI** | Ollama `gemma4:latest` (`POST /api/chat` structured JSON streaming) + auto-detected `nomic-embed-text:latest` 768-dim embeddings (with `local-ngram-768` fallback; optional `GoogleGenAIProvider` override) |
| **Database** | PostgreSQL 17 (`pgvector/pgvector:pg17`), partial HNSW cosine index (`ix_note_chunks_embedding_hnsw_768`), `tsvector` (`'simple'`), `pg_trgm` |
| **Security & Backups** | Argon2id password hashing, CSRF + HttpOnly session cookies, untrusted-data XML delimiters in prompts, `pg_dump` → gzip → Scrypt + AES-256-GCM → immediate `pg_restore --list` & SHA-256 manifest verification |
| **CI / Showcase** | GitHub Actions ([ci.yml](.github/workflows/ci.yml), [pages.yml](.github/workflows/pages.yml)), Playwright E2E, `pytest`, GitHub Pages interactive browser sandbox |

---

## ⚡ Quick Start

### 1. Prerequisites
- **Docker Desktop** and **Python 3.12+**
- **Ollama** running locally with `gemma4:latest` and `nomic-embed-text:latest`:
  ```bash
  ollama pull gemma4:latest
  ollama pull nomic-embed-text:latest
  ollama list   # confirm both models are ready
  ```
  *(Inside Docker, the `app` container reaches your host Ollama automatically via `http://host.docker.internal:11434`.)*

### 2. Initialize Environment & Launch
```bash
# 1. Create the external Postgres volume & generate .env secrets
#    (Save your generated BACKUP_PASSPHRASE somewhere safe outside .env!)
python scripts/setup.py

# 2. Build and start PostgreSQL 17 + FastAPI + React UI
docker compose up -d --build
```
Open **`http://localhost:8000`** — your vault is live and 100% private.

### 3. Saving Battery Between Sessions
```bash
# Sync verified encrypted backups offsite and stop containers cleanly
# (keeps the external qa1226_pgdata volume completely intact)
python scripts/sync_offsite.py
docker compose stop

# Later, start right back up (auto-catches up backups, retries & digests)
docker compose start
```

<details>
<summary><strong>Development Mode (Hot Reload)</strong></summary>

```bash
# Terminal 1 — Database only
docker compose up -d db

# Terminal 2 — FastAPI with reload
cd backend
..\.venv\Scripts\uvicorn app.main:app --reload --port 8000   # Linux/macOS: .venv/bin/uvicorn

# Terminal 3 — Vite dev server (proxies /api to :8000)
cd frontend
npm run dev
```
</details>

<details>
<summary><strong>Environment Variables Reference (<code>.env.example</code>)</strong></summary>

| Variable | Purpose |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Local PostgreSQL credentials |
| `DATABASE_URL` | SQLAlchemy URL (`postgresql+psycopg://...`) |
| `AI_PROVIDER` | `ollama` (default, 100% local), `auto`, or `gemini` |
| `OLLAMA_BASE_URL` | Host Ollama URL (`http://127.0.0.1:11434` for CLI scripts) |
| `OLLAMA_DOCKER_URL` | Container-to-host Ollama URL (`http://host.docker.internal:11434`) |
| `OLLAMA_CHAT_MODEL` | Default `gemma4:latest` |
| `OLLAMA_EMBED_MODEL` | Blank to auto-detect `nomic-embed-text:latest` (falls back to `local-ngram-768`) |
| `OLLAMA_THINK` | `false` (default, fast structured JSON) or `true` (stream reasoning tokens) |
| `OLLAMA_TIMEOUT_SECONDS` | Local inference timeout in seconds (default `180`) |
| `GEMINI_EMBED_DIM` | Embedding vector size (default `768`) |
| `GEMINI_API_KEY` | Optional — leave empty for 100% local privacy |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_APP_PASSWORD` | Optional Gmail SMTP (`smtp.gmail.com:587`) for 6:00 AM morning digest |
| `MAIL_FROM_NAME` | Sender display name (`Project -QA1226`) |
| `APP_BASE_URL` | Base URL (`http://localhost:8000` locally) |
| `SECRET_KEY` | 64-char random hex secret for HMAC OTPs & unsubscribe tokens |
| `ADMIN_EMAIL` | Alert recipient if backup verification fails or grows >48h stale |
| `BACKUP_DIR`, `BACKUP_OFFSITE_DIR` | Local (`./backups`) and offsite mirror folder (e.g. Google Drive) |
| `BACKUP_PASSPHRASE` | AES-256-GCM encryption passphrase (**store a copy outside `.env`!**) |
| `APP_ENV`, `DEV_OTP_CONSOLE`, `CRON_SECRET` | Environment mode, dev console OTP logging, and internal cron token |

</details>

---

## 🛠 Daily Operations & Scripts

| Command | Description |
| --- | --- |
| `python scripts/status.py` | DB health, active AI provider/models, last verified backup, offsite status, note counts |
| `python scripts/backup.py` | Create and immediately verify an encrypted backup |
| `python scripts/sync_offsite.py` | Mirror verified local backups to `BACKUP_OFFSITE_DIR` with SHA-256 checks |
| `python scripts/verify_backup.py` | Decrypt and validate the latest backup against its manifest |
| `python scripts/restore.py <file> --to-new-db` | Restore into a scratch DB and verify row counts & checksums |
| `python scripts/verify_data.py` | Audit SHA-256 checksums, orphan entities, and missing embeddings |
| `python scripts/eval_rag.py --retrieval-only` | Run the 42-case RAG evaluation suite (`--provider ollama` for live Gemma 4; `--compare` for diffs) |
| `python scripts/import_inbox.py pack \| ingest` | Pack or ingest encrypted `.qa1226.enc` mobile/Drive drop-inbox notes safely |
| `python scripts/reindex.py --embeddings-only` | Rebuild chunk vectors (`--persona` rebuilds `About Me`; `--force` re-extracts metadata) |
| `python scripts/migrate.py` | Safe Alembic migration runner (takes a verified pre-migration backup first) |
| `python scripts/seed.py` | Seed demo notes for `demo@qa1226.local` (refuses to run beside real accounts unless `--force`) |

---

## 📌 Design Notes & Limitations

- **Single-node local-first design**: Scheduled jobs (5-minute dirty backup check, 02:00 nightly backup, 6:00 AM digest, retry worker) run while the app is up, with automatic catch-up on startup.
- **Laptop LLM latency**: `gemma4:latest` (~8B `Q4_K_M`) takes roughly 15–45s per extraction on typical laptops (`OLLAMA_THINK=false`), streamed live in the Pipeline Inspector; raw notes commit in `<50ms` so you can navigate away immediately without losing anything.
- **Scaling**: Vector retrieval uses a 768-dim partial HNSW index (`vector_cosine_ops`) filtered by `user_id` and `embedding_model`, while counting queries run uncapped SQL + entity scans (default batch cap `max_notes=500` per query).
- **Guides**: See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) and [MIGRATE_TO_HOSTED.md](MIGRATE_TO_HOSTED.md) for disaster recovery and optional cloud migration paths.

---

<div align="center">

Built by **Yaswanth Kumar Mallela**  
[GitHub](https://github.com/yaswanthkumarmallela01) · [LinkedIn](https://www.linkedin.com/in/yaswanthkumarmallela01/) · [Live Showcase](https://yaswanthkumarmallela01.github.io/Project-QA1226/) · [Demo Video](https://drive.google.com/file/d/1hvhEcJrl6Gd1HMrfEYLuhGuuD-9vtgS_/view?usp=sharing)

</div>
