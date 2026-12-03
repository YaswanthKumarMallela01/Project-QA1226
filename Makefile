PYTHON ?= .venv/Scripts/python.exe
ifeq ($(OS),)
  PYTHON := .venv/bin/python
endif

.PHONY: setup up down backup sync-offsite verify-backup restore status reindex test verify-data

setup:
	$(PYTHON) scripts/setup.py

up:
	docker compose up -d --build

down:
	docker compose down

backup:
	$(PYTHON) scripts/backup.py

sync-offsite:
	$(PYTHON) scripts/sync_offsite.py

verify-backup:
	$(PYTHON) scripts/verify_backup.py

restore:
	@if [ -z "$(FILE)" ]; then echo "Usage: make restore FILE=backups/<file>.dump.gz.enc"; exit 1; fi
	$(PYTHON) scripts/restore.py "$(FILE)" --to-new-db

status:
	$(PYTHON) scripts/status.py

reindex:
	$(PYTHON) scripts/reindex.py

verify-data:
	$(PYTHON) scripts/verify_data.py

test:
	$(PYTHON) -m pytest -v
