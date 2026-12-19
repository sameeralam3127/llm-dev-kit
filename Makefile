# Local commands, matching what CI runs. `make help` lists them.
# Run from an activated Python 3.12 virtualenv; `make install` fills it.

PYTHON ?= python

.DEFAULT_GOAL := help
.PHONY: help install lock lock-check audit-deps lint typecheck test test-python test-web build-web check up down wipe smoke gateway-check replica-check backup restore restore-check quickstart e2e lite-secrets lite-up lite-down lite-wipe lite-backup lite-restore lite-restore-check lite-smoke

help: ## List the targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-13s %s\n", $$1, $$2}'

install: ## Install the Python dev tools (from the hash lock) and the web app's dependencies
	$(PYTHON) -m pip install --require-hashes -r requirements-dev.lock
	$(PYTHON) -m pip install --no-deps --no-build-isolation -r requirements-local.txt
	$(PYTHON) -m pip check
	cd web && npm ci

lock: ## Regenerate the Python hash locks after changing a requirements file (needs uv)
	scripts/lock-python.sh

lock-check: ## Fail if a Python lock no longer matches its requirements files
	scripts/lock-python.sh --check

audit-deps: ## Check the Python locks for known vulnerabilities (pip-audit)
	scripts/lock-python.sh --audit

lint: ## ruff and ESLint
	ruff check services tests
	ruff format --check services tests
	cd web && npm run lint

typecheck: ## mypy and tsc
	mypy
	cd web && npm run typecheck

test-python: ## Python tests (Postgres-backed tests need Docker running)
	$(PYTHON) -m pytest

test-web: ## Web unit tests
	cd web && npm test

test: test-python test-web ## All unit and integration tests

build-web: ## Production build of the web app, as CI does it
	cd web && DATABASE_URL=file:/tmp/build.db AUTH_SECRET=build-placeholder-not-a-real-credential npm run build

check: lint typecheck test ## Everything CI checks before a merge, except the image builds

quickstart: ## From a fresh clone to a cited answer: checks, .env, start, sample upload, timed answer
	scripts/quickstart.sh

up: ## Build and start the stack, waiting until every service is healthy
	docker compose up -d --build --wait

down: ## Stop the stack and remove containers left behind by removed services (volumes are kept)
	docker compose down --remove-orphans

wipe: ## Stop the stack and remove containers, networks, and named volumes (keeps ./secrets and .env)
	scripts/wipe.sh

smoke: ## Read-only smoke test of the running stack, through the gateway
	scripts/smoke.sh

gateway-check: ## Stop the web container briefly and check the gateway's answers (not read-only: web restarts)
	scripts/gateway-failure-check.sh

replica-check: ## Kill one rag-service replica and check the gateway fails over (not read-only: it restarts)
	scripts/replica-failover-check.sh

backup: ## Back up the running stack into backups/ (Chroma pauses for seconds; see docs/backup.md)
	scripts/backup.sh

restore: ## Restore ARCHIVE=backups/<file>.tar.gz[.enc] into a fresh stack
	@test -n "$(ARCHIVE)" || { echo "usage: make restore ARCHIVE=backups/<file>.tar.gz[.enc]"; exit 1; }
	scripts/restore.sh "$(ARCHIVE)"

restore-check: ## Back up, restore into a throwaway stack and compare (see docs/backup.md)
	scripts/restore-check.sh

e2e: up smoke ## Start the stack, then smoke-test it

lite-secrets: ## Generate local Docker secret files under ./secrets/ (idempotent)
	scripts/init-secrets.sh

lite-up: lite-secrets ## Build and start the v3 lite stack (Postgres, core-api, model-gateway, ingest-worker, edge)
	docker compose -p llm-dev-kit-lite -f compose.lite.yml up -d --build --wait

lite-down: ## Stop the v3 lite stack (volumes and ./secrets are kept)
	docker compose -p llm-dev-kit-lite -f compose.lite.yml down --remove-orphans

lite-wipe: ## Stop the v3 lite stack and remove containers, networks, and named volumes (keeps ./secrets and .env)
	COMPOSE="docker compose -p llm-dev-kit-lite -f compose.lite.yml" scripts/wipe.sh

lite-backup: ## Back up the v3 lite Postgres database (app + core schemas) into backups/
	scripts/backup-lite.sh

lite-restore: ## Restore ARCHIVE=backups/<file>.dump[.enc] into a fresh v3 lite stack
	@test -n "$(ARCHIVE)" || { echo "usage: make lite-restore ARCHIVE=backups/<file>.dump[.enc]"; exit 1; }
	scripts/restore-lite.sh "$(ARCHIVE)"

lite-restore-check: ## Back up (encrypted), wipe, restore and verify RAG on the v3 lite stack
	scripts/restore-lite-check.sh

lite-smoke: ## Smoke test the running v3 lite stack (auth, 401s, sovereign egress, secrets)
	COMPOSE="docker compose -p llm-dev-kit-lite -f compose.lite.yml" scripts/smoke-lite.sh
