#!/usr/bin/env bash
# Back up a running stack into one dated archive, without stopping the stack.
#
#   docker compose up -d --wait
#   scripts/backup.sh                      # writes backups/llm-dev-kit-<UTC time>.tar.gz
#
# The archive holds:
#   web.db        the web app's SQLite database (users, chats, API key hashes,
#                 encrypted signing keys and SSO provider client secrets), copied
#                 with SQLite's VACUUM INTO inside the web container: a consistent
#                 snapshot of a live database, never a file copy of one.
#   chroma.tar    the document index. Chroma keeps part of its index in memory
#                 and flushes it on shutdown, so it is stopped for the few
#                 seconds the copy takes and started again. Questions asked in
#                 that window fail to retrieve; everything else keeps working.
#   MANIFEST      what was copied, when, from which project, with SHA-256 sums
#                 and the user, chat and chunk counts at backup time.
#
# Observability volumes (prometheus_data, tempo_data, loki_data, grafana_data)
# hold telemetry only and are not included.
#
# It never includes .env: AUTH_SECRET and the other secrets belong in your
# password manager or secrets store, not next to the data they protect. See
# docs/backup.md.
#
# The archive contains personal data (accounts, chat history, documents). It is
# written with mode 600 along with a .sha256 sidecar.
#
# Optional encryption at rest:
#   BACKUP_PASSPHRASE='...' scripts/backup.sh
#   Encrypts with openssl (AES-256-CBC, PBKDF2, salted) and writes .tar.gz.enc
#   plus .tar.gz.enc.sha256. The passphrase is never logged or stored.
#
# Optional retention pruning:
#   BACKUP_KEEP_COUNT=7 scripts/backup.sh
#   Deletes oldest matching llm-dev-kit-*.tar.gz[.enc] archives (and .sha256
#   sidecars) beyond that count. Never deletes the archive just created.
#
# COMPOSE sets the compose command, for a stack that is not the default one:
#   COMPOSE="docker compose -p other -f docker-compose.yml" scripts/backup.sh
# BACKUP_DIR sets where the archive goes (default: backups/).
# Needs bash, docker and docker compose (plus openssl if BACKUP_PASSPHRASE is set).
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP_COUNT="${BACKUP_KEEP_COUNT:-}"
PASSPHRASE="${BACKUP_PASSPHRASE:-}"
umask 077

die() { printf 'backup: %s\n' "$1" >&2; exit 1; }

if [[ -n $KEEP_COUNT && ! $KEEP_COUNT =~ ^[1-9][0-9]*$ ]]; then
  die "BACKUP_KEEP_COUNT must be a positive integer (got: $KEEP_COUNT)"
fi
if [[ -n $PASSPHRASE ]]; then
  command -v openssl >/dev/null 2>&1 || die "openssl is required when BACKUP_PASSPHRASE is set"
fi

read -r -a compose_cmd <<< "$COMPOSE"
running() { "${compose_cmd[@]}" ps -q "$1" 2>/dev/null; }
any_container() { "${compose_cmd[@]}" ps -aq "$1" 2>/dev/null | head -n 1; }

web=$(running web)
[[ -n $web ]] || die "the web container is not running; start the stack first (docker compose up -d --wait)"
chroma=$(any_container chroma)
[[ -n $chroma ]] || die "no chroma container in this project"

project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$web")
# Any image with tar and sh does for copying volumes; Chroma's is already here.
helper=$(docker inspect -f '{{.Config.Image}}' "$chroma")

volume() {
  docker volume ls -q \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.volume=$1"
}

mkdir -p "$BACKUP_DIR"
stage=$(mktemp -d "$BACKUP_DIR/.staging-XXXXXX")
# The service stopped for a copy, if any: started again even on failure.
stopped=""
cleanup() {
  if [[ -n $stopped ]]; then
    "${compose_cmd[@]}" start "$stopped" >/dev/null 2>&1 || true
  fi
  rm -rf "$stage"
}
trap cleanup EXIT

stamp=$(date -u +%Y%m%dT%H%M%SZ)
echo "Backing up project $project"

# 1. The web database: a consistent snapshot of the live file, with counts.
snapshot=/tmp/ldk-backup-$stamp.db
# shellcheck disable=SC2016 # JavaScript template literals, not shell
counts=$("${compose_cmd[@]}" exec -T web node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const target = process.argv[1];
  const live = new DatabaseSync("/data/web.db", { readOnly: true });
  live.prepare("VACUUM INTO ?").run(target);
  live.close();
  const copy = new DatabaseSync(target, { readOnly: true });
  const ok = copy.prepare("PRAGMA integrity_check").get();
  if (Object.values(ok)[0] !== "ok") { console.error("integrity check failed"); process.exit(1); }
  const n = (t) => copy.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n;
  process.stdout.write(`users=${n("User")} chats=${n("Chat")}\n`);
' "$snapshot")
"${compose_cmd[@]}" exec -T web cat "$snapshot" >"$stage/web.db"
"${compose_cmd[@]}" exec -T web rm -f "$snapshot"
echo "  web.db      $(wc -c <"$stage/web.db" | tr -d ' ') bytes ($counts)"

# Copy a volume to <name>.tar with the service that writes it stopped.
copy_volume() {
  local service=$1 key=$2 name=$3 vol was_running
  vol=$(volume "$key")
  [[ -n $vol ]] || return 1
  was_running=$(running "$service")
  if [[ -n $was_running ]]; then
    stopped=$service
    "${compose_cmd[@]}" stop "$service" >/dev/null
  fi
  docker run --rm -v "$vol:/v:ro" --entrypoint tar "$helper" -C /v -cf - . >"$stage/$name.tar"
  if [[ -n $was_running ]]; then
    "${compose_cmd[@]}" start "$service" >/dev/null
    stopped=""
  fi
  echo "  $name.tar  $(wc -c <"$stage/$name.tar" | tr -d ' ') bytes"
}

# 2. Chunks first, so the count matches what is copied.
chunks=$("${compose_cmd[@]}" exec -T rag-service python -c '
import os, chromadb
client = chromadb.HttpClient(host=os.environ.get("CHROMA_HOST", "chroma"), port=int(os.environ.get("CHROMA_PORT", "8000")))
print(sum(c.count() for c in client.list_collections()))
' 2>/dev/null) || chunks=unknown
copy_volume chroma chroma_data chroma || die "no chroma_data volume in project $project"
# Up to 1.1.1 the volume was mounted where Chroma 1.x does not write, so it
# can be empty while the index lives in the container. Never call that a backup.
tar -tf "$stage/chroma.tar" | grep -q 'chroma\.sqlite3$' ||
  die "the chroma_data volume holds no index (chroma.sqlite3). If your stack predates the /data mount, see \"Chroma's volume, in 1.1.1 and earlier\" in docs/backup.md"

sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
{
  echo "llm-dev-kit backup"
  echo "created=$stamp"
  echo "project=$project"
  echo "version=$(cat .github/version.txt 2>/dev/null || echo unknown)"
  echo "$counts chunks=$chunks"
  echo "contains personal data: protect and encrypt this archive"
  (cd "$stage" && sha ./*.db ./*.tar)
} >"$stage/MANIFEST"

raw_archive="$stage/llm-dev-kit-$stamp.tar.gz"
tar -czf "$raw_archive" -C "$stage" MANIFEST web.db chroma.tar

if [[ -n $PASSPHRASE ]]; then
  archive="$BACKUP_DIR/llm-dev-kit-$stamp.tar.gz.enc"
  export BACKUP_PASSPHRASE="$PASSPHRASE"
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -in "$raw_archive" -out "$archive"
else
  archive="$BACKUP_DIR/llm-dev-kit-$stamp.tar.gz"
  mv "$raw_archive" "$archive"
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
    for f in "$BACKUP_DIR"/llm-dev-kit-*.tar.gz "$BACKUP_DIR"/llm-dev-kit-*.tar.gz.enc; do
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
    echo "Pruned $pruned old backup(s) (keeping $KEEP_COUNT)."
  fi
fi

echo "Wrote $archive ($counts chunks=$chunks)"
echo "Wrote $archive.sha256"
if [[ -n $PASSPHRASE ]]; then
  echo "Archive is encrypted with AES-256-CBC (PBKDF2). Keep your passphrase separate from the backup."
else
  echo "It contains personal data: keep it private and encrypt it before copying it off this machine (or set BACKUP_PASSPHRASE)."
fi
