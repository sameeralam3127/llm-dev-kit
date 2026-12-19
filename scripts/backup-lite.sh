#!/usr/bin/env bash
# Back up the v3 `lite` stack's Postgres database (`compose.lite.yml`).
#
#   scripts/backup-lite.sh     # writes backups/llm-dev-kit-lite-<UTC time>.dump
#
# Runs `pg_dump -Fc` (custom format) as `postgres` covering BOTH `app` and
# `core` schemas (users, chats, workspaces, API keys, audit events,
# core.document_blobs, and pgvector embeddings). Redis is excluded as a
# disposable cache.
#
# Ownership and least-privilege grants are preserved in the archive so
# scripts/restore-lite.sh restores `ldk_web` ownership on `app` and runtime
# role grants on `core` accurately.
#
# Never includes ./secrets/* or .env: back those up separately in your password
# manager or secrets store (see docs/backup.md).
#
# Output files are written with mode 600 along with a .sha256 sidecar.
#
# Optional encryption at rest:
#   BACKUP_PASSPHRASE='...' scripts/backup-lite.sh
#   Encrypts with openssl (AES-256-CBC, PBKDF2, salted) and writes .dump.enc
#   plus .dump.enc.sha256. The passphrase is never logged or stored.
#
# Optional retention pruning:
#   BACKUP_KEEP_COUNT=7 scripts/backup-lite.sh
#   Deletes oldest matching llm-dev-kit-lite-*.dump[.enc] archives (and .sha256
#   sidecars) beyond that count. Never deletes the archive just created.
#
# COMPOSE sets the compose command (default: docker compose -p llm-dev-kit-lite -f compose.lite.yml).
# BACKUP_DIR sets where the archive goes (default: backups/).
# Needs bash, docker and docker compose (plus openssl if BACKUP_PASSPHRASE is set).
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose -p llm-dev-kit-lite -f compose.lite.yml}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
POSTGRES_DB="${POSTGRES_DB:-llm_dev_kit}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
KEEP_COUNT="${BACKUP_KEEP_COUNT:-}"
PASSPHRASE="${BACKUP_PASSPHRASE:-}"
umask 077

die() { printf 'backup-lite: %s\n' "$1" >&2; exit 1; }

if [[ -n $KEEP_COUNT && ! $KEEP_COUNT =~ ^[1-9][0-9]*$ ]]; then
  die "BACKUP_KEEP_COUNT must be a positive integer (got: $KEEP_COUNT)"
fi
if [[ -n $PASSPHRASE ]]; then
  command -v openssl >/dev/null 2>&1 || die "openssl is required when BACKUP_PASSPHRASE is set"
fi

read -r -a compose_cmd <<< "$COMPOSE"
pg_cid=$("${compose_cmd[@]}" ps -q postgres 2>/dev/null || true)
[[ -n $pg_cid ]] || die "the postgres container is not running; start the lite stack first (make lite-up)"

pg_exec() {
  # shellcheck disable=SC2016 # Expanded inside the postgres container, not the host shell.
  "${compose_cmd[@]}" exec -T postgres sh -c \
    'PGPASSWORD="$(cat /run/secrets/POSTGRES_PASSWORD)" exec "$@"' _ "$@"
}

pg_exec pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1 ||
  die "postgres is not ready to accept connections for database $POSTGRES_DB"

mkdir -p "$BACKUP_DIR"
stage=$(mktemp -d "$BACKUP_DIR/.staging-lite-XXXXXX")
trap 'rm -rf "$stage"' EXIT

stamp=$(date -u +%Y%m%dT%H%M%SZ)
raw_dump="$stage/llm-dev-kit-lite-$stamp.dump"

echo "Backing up v3 lite Postgres database ($POSTGRES_DB: schemas app, core)"
pg_exec pg_dump \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  -Fc \
  -n app \
  -n core \
  >"$raw_dump"

[[ -s $raw_dump ]] || die "pg_dump produced an empty file"
pg_exec pg_restore --list <"$raw_dump" >/dev/null || die "pg_dump output failed pg_restore --list validation"

# Best-effort summary counts (never fail backup if a table does not exist yet).
query_count() {
  local sql=$1
  pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "$sql" 2>/dev/null || echo "unknown"
}
users=$(query_count 'SELECT count(*) FROM app."User"')
workspaces=$(query_count 'SELECT count(*) FROM core.workspaces')
documents=$(query_count 'SELECT count(*) FROM core.documents')
blobs=$(query_count 'SELECT count(*) FROM core.document_blobs')
chunks=$(query_count 'SELECT count(*) FROM core.chunks')
counts="users=$users workspaces=$workspaces documents=$documents blobs=$blobs chunks=$chunks"

echo "  dump        $(wc -c <"$raw_dump" | tr -d ' ') bytes ($counts)"

sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

if [[ -n $PASSPHRASE ]]; then
  archive="$BACKUP_DIR/llm-dev-kit-lite-$stamp.dump.enc"
  export BACKUP_PASSPHRASE="$PASSPHRASE"
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -in "$raw_dump" -out "$archive"
else
  archive="$BACKUP_DIR/llm-dev-kit-lite-$stamp.dump"
  mv "$raw_dump" "$archive"
fi
chmod 600 "$archive"

archive_name=$(basename "$archive")
(cd "$BACKUP_DIR" && sha "$archive_name") >"$archive.sha256"
chmod 600 "$archive.sha256"

if [[ -n $KEEP_COUNT ]]; then
  pruned=0
  existing=()
  while IFS= read -r entry; do
    [[ -n $entry ]] && existing+=("$entry")
  done < <(
    for f in "$BACKUP_DIR"/llm-dev-kit-lite-*.dump "$BACKUP_DIR"/llm-dev-kit-lite-*.dump.enc; do
      [[ -f $f ]] && printf '%s\n' "$(basename "$f")"
    done | LC_ALL=C sort
  )
  total=${#existing[@]}
  if (( total > KEEP_COUNT )); then
    to_remove=$((total - KEEP_COUNT))
    for name in "${existing[@]}"; do
      (( to_remove > 0 )) || break
      candidate="$BACKUP_DIR/$name"
      if [[ $name == "$archive_name" ]]; then
        continue
      fi
      rm -f -- "$candidate" "$candidate.sha256"
      echo "  pruned $candidate"
      pruned=$((pruned + 1))
      to_remove=$((to_remove - 1))
    done
  fi
  if (( pruned > 0 )); then
    echo "Pruned $pruned old lite backup(s) (keeping $KEEP_COUNT)."
  fi
fi

echo "Wrote $archive ($counts)"
echo "Wrote $archive.sha256"
if [[ -n $PASSPHRASE ]]; then
  echo "Archive is encrypted with AES-256-CBC (PBKDF2). Keep your passphrase separate from the backup."
else
  echo "It contains personal data: keep it private and encrypt it before copying it off this machine (or set BACKUP_PASSPHRASE)."
fi
echo "Reminder: ./secrets/ and .env are NOT included. Back up ./secrets/ separately (especially auth_secret and api_key_pepper) in your password manager or secrets store."
