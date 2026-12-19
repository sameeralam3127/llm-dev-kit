#!/usr/bin/env bash
# Restore the v3 `lite` stack's Postgres database from scripts/backup-lite.sh.
#
#   scripts/restore-lite.sh backups/llm-dev-kit-lite-20261203T101500Z.dump
#   BACKUP_PASSPHRASE='...' scripts/restore-lite.sh backups/llm-dev-kit-lite-20261203T101500Z.dump.enc
#
# Meant for a fresh stack (empty `app` and `core` schemas). Refuses to
# overwrite a database that already has tables in `app` or `core` unless
# RESTORE_OVERWRITE=1 is set.
#
# Steps:
#   1. Verify the .sha256 sidecar checksum (and decrypt .enc if needed).
#   2. Ensure `postgres` is running and healthy.
#   3. Validate the archive with `pg_restore --list`.
#   4. Refuse to overwrite a non-empty database unless RESTORE_OVERWRITE=1.
#   5. Stop app services (`web`, `core-api`, `ingest-worker`, `model-gateway`).
#   6. Ensure `vector` extension and runtime roles exist, drop `core`/`app`,
#      and run `pg_restore --exit-on-error --single-transaction` preserving
#      schema ownership (`ldk_web` on `app`, `postgres` on `core`) and
#      least-privilege grants.
#   7. Run `core-migrate` to sync role passwords from ./secrets/* and apply any
#      newer Alembic migrations.
#   8. Bring the full lite stack back up and wait until healthy.
#
# Restore with the same ./secrets/ (especially auth_secret and api_key_pepper)
# the backup was taken under; see docs/backup.md.
#
# COMPOSE sets the compose command (default: docker compose -p llm-dev-kit-lite -f compose.lite.yml).
# Needs bash, docker and docker compose (plus openssl for .enc archives).
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose -p llm-dev-kit-lite -f compose.lite.yml}"
OVERWRITE="${RESTORE_OVERWRITE:-0}"
PASSPHRASE="${BACKUP_PASSPHRASE:-}"
POSTGRES_DB="${POSTGRES_DB:-llm_dev_kit}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
umask 077

die() { printf 'restore-lite: %s\n' "$1" >&2; exit 1; }

archive=${1:-}
[[ -n $archive && -f $archive ]] || die "usage: scripts/restore-lite.sh <archive.dump[.enc]>"

sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

# 1. Verify checksum sidecar before decrypting or touching Postgres.
[[ -f "$archive.sha256" ]] ||
  die "missing checksum file $archive.sha256; refuse to restore an unverified dump"
expected=$(awk '{print $1}' "$archive.sha256" | head -n 1)
actual=$(sha "$archive" | awk '{print $1}')
[[ -n $expected && $actual == "$expected" ]] ||
  die "$archive does not match checksum in $archive.sha256"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

dump_file="$archive"
if [[ $archive == *.enc ]]; then
  [[ -n $PASSPHRASE ]] ||
    die "$archive is encrypted (.enc); set BACKUP_PASSPHRASE to decrypt it"
  command -v openssl >/dev/null 2>&1 ||
    die "openssl is required to decrypt $archive"
  dump_file="$stage/restore.dump"
  export BACKUP_PASSPHRASE="$PASSPHRASE"
  openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in "$archive" -out "$dump_file" 2>/dev/null ||
    die "failed to decrypt $archive (wrong BACKUP_PASSPHRASE or corrupted archive)"
fi

read -r -a compose_cmd <<< "$COMPOSE"
project=$("${compose_cmd[@]}" config 2>/dev/null | sed -n 's/^name: //p' | head -n 1)
[[ -n $project ]] || die "could not read the compose project (does \$COMPOSE config work?)"

pg_exec() {
  # shellcheck disable=SC2016 # Expanded inside the postgres container, not the host shell.
  "${compose_cmd[@]}" exec -T postgres sh -c \
    'PGPASSWORD="$(cat /run/secrets/POSTGRES_PASSWORD)" exec "$@"' _ "$@"
}

# 2. Ensure Postgres is running and healthy.
echo "Ensuring postgres is running for project $project"
"${compose_cmd[@]}" up -d --wait postgres

# 3. Validate the dump header and TOC before modifying anything.
pg_exec pg_restore --list <"$dump_file" >/dev/null ||
  die "$archive is not a valid PostgreSQL custom-format dump"

# 4. Refuse to overwrite a non-empty database unless explicitly allowed.
table_count=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('app', 'core') AND table_type = 'BASE TABLE';")
if [[ ${table_count:-0} -gt 0 ]]; then
  [[ $OVERWRITE == 1 ]] ||
    die "database $POSTGRES_DB already has $table_count table(s) in schemas app/core. Restore into a fresh stack, or set RESTORE_OVERWRITE=1 to replace its data"
  echo "  RESTORE_OVERWRITE=1 set: replacing $table_count existing table(s) in $POSTGRES_DB"
fi

# 5. Stop application services during restore so no active writes or locks interfere.
echo "Stopping app services (web, core-api, ingest-worker, model-gateway)"
"${compose_cmd[@]}" stop web core-api ingest-worker model-gateway >/dev/null 2>&1 || true

# 6. Prepare pgvector extension and least-privilege roles so pg_restore preserves
# exact owners (ldk_web on app, postgres on core) and grants without --no-owner.
echo "Preparing extension and roles"
pg_exec psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['ldk_core_api', 'ldk_ingest_worker', 'ldk_model_gateway', 'ldk_web']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END
$$;
DROP SCHEMA IF EXISTS core CASCADE;
DROP SCHEMA IF EXISTS app CASCADE;
SQL

echo "Restoring $archive into $POSTGRES_DB"
pg_exec pg_restore \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  --exit-on-error \
  --single-transaction \
  <"$dump_file"

# 7. Sync runtime role passwords from ./secrets/* and apply any newer migrations.
echo "Running core-migrate to sync role passwords and schema state"
"${compose_cmd[@]}" run --rm core-migrate

# 8. Bring the stack back up and wait until healthy.
echo "Starting lite stack"
"${compose_cmd[@]}" up -d --wait

echo "Restored $archive into project $project."
echo "Reminder: verify ./secrets/ matches the backup (especially auth_secret and api_key_pepper), then sign in and check your workspaces and documents."
