# Migrating to Hosted Postgres & Public Deployment (Later Phase)

Project -QA1226 is intentionally built on **plain PostgreSQL** (`pgvector` + `pg_trgm`) with no proprietary Supabase/Neon API calls, so moving from your local Docker database to a managed cloud Postgres later is straightforward.

> **Note**: Follow this guide only when you decide to move off your own computer. Keep your local installation untouched during the transition.

---

## Phase 1: Moving to Managed PostgreSQL (Supabase, Neon, RDS, etc.)

1. **Provision a Postgres 17 database** with `pgvector` and `pg_trgm` enabled (most providers offer one-click extensions; run `CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;`).
2. **Take a final verified local backup**:
   ```bash
   python scripts/backup.py
   ```
3. **Decrypt & dump/restore into the hosted database**:
   If using a plain Postgres connection string from your provider (`HOSTED_DATABASE_URL`):
   - First verify your local backup (`python scripts/verify_backup.py`).
   - Run Alembic migrations against the hosted DB (`DATABASE_URL=<HOSTED_DATABASE_URL> python scripts/migrate.py`) or restore your custom dump directly using `pg_restore --no-owner --no-privileges --dbname="$HOSTED_DATABASE_URL"`.
4. **Verify exact row-count & checksum parity**:
   Compare `python scripts/verify_data.py` against local vs hosted `DATABASE_URL` and confirm identical counts for `users`, `notes`, `note_chunks`, `note_revisions`, `entities`, `note_entities`, and `digest_logs`.
5. **Keep your local copy running/preserved for at least 7 days**:
   Do **not** delete your local `qa1226_pgdata` Docker volume or `./backups/` for at least a week after cutover while observing hosted automated backups/point-in-time recovery.
6. **Switch `DATABASE_URL`**:
   Update `DATABASE_URL` in your hosted environment (with `?sslmode=require` if required by the provider) and restart the app.

---

## Phase 2: What Changes for Public / Internet-Facing Deployment

Running locally on `http://localhost:8000` differs from exposing the app publicly in four key ways:

1. **HTTPS & Cookies**:
   - Terminate TLS behind a reverse proxy (Caddy, Nginx, Cloudflare, Fly.io, Render, etc.).
   - Set `APP_BASE_URL=https://your-domain.com`. Project -QA1226 automatically enables the `Secure` flag on session and CSRF cookies whenever `APP_BASE_URL` begins with `https://`.
   - Set `APP_ENV=production` and `DEV_OTP_CONSOLE=false` (startup enforces this and rejects insecure defaults).
2. **Real Domain & DNS**:
   - Point your domain (`A`/`CNAME`) at the reverse proxy and set trusted proxy headers (`X-Forwarded-For`) so per-IP rate limiting reflects real client IPs.
3. **Hosted Cron / Scheduler**:
   - In multi-worker or serverless deployments, disable the in-process duplicate scheduler or keep a single worker and trigger the daily digest reliably via an external cron (GitHub Actions, Cloud Scheduler, Render Cron) calling:
     ```http
     POST https://your-domain.com/internal/cron/tick
     X-Cron-Secret: <your-strong-CRON_SECRET>
     ```
     every 15 minutes (digest delivery remains idempotent via `digest_logs` unique `(user_id, local_date)`).
4. **Domain-Based Email Authentication (Deliverability)**:
   - Personal Gmail SMTP works well for personal/single-owner use, but for multiple public users switch to a transactional email domain/provider (Postmark, Resend, SES) with **SPF**, **DKIM**, and **DMARC** DNS records configured for your sending domain so OTPs and morning digests stay out of spam folders.
