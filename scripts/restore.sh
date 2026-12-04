#!/usr/bin/env bash
# Rebuild a stack's data from an archive written by scripts/backup.sh.
#
#   scripts/restore.sh backups/llm-dev-kit-20261203T101500Z.tar.gz
#
# Meant for a fresh stack: a new machine, or one whose volumes are gone. It
# creates the stack's containers and volumes without starting them, writes the
# web database and the document index into the volumes, then starts the stack
# and waits until it is healthy.
#
# It refuses to overwrite a stack that already has a web database, so a
# mistyped command cannot replace live data. RESTORE_OVERWRITE=1 overrides
# that, after stopping the stack.
#
# Restore with the same AUTH_SECRET the backup was taken under (from your
# secrets store, not the archive): it decrypts the stored signing keys. With a
# different one, people can still sign in with their passwords, but every API
# key exchange and issued token stops verifying until keys are reissued.
#
# COMPOSE sets the compose command, as for scripts/backup.sh. An archive with
# Keycloak data needs the sso profile: COMPOSE="docker compose --profile sso".
# Needs bash, tar, docker and docker compose.
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose}"
OVERWRITE="${RESTORE_OVERWRITE:-0}"
umask 077

die() { printf 'restore: %s\n' "$1" >&2; exit 1; }

archive=${1:-}
[[ -n $archive && -f $archive ]] || die "usage: scripts/restore.sh <archive.tar.gz>"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
tar -xzf "$archive" -C "$stage"
[[ -f $stage/MANIFEST && -f $stage/web.db && -f $stage/chroma.tar ]] ||
  die "$archive is not an llm-dev-kit backup (no MANIFEST, web.db or chroma.tar)"

# Every file is checked against the sums recorded at backup time.
sha() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
while read -r sum file; do
  [[ $(sha "$stage/$file" | cut -d' ' -f1) == "$sum" ]] || die "$file does not match its checksum"
done < <(grep -E '^[0-9a-f]{64} ' "$stage/MANIFEST")
echo "Restoring $archive"
grep -E '^(created|project|version|users)=' "$stage/MANIFEST" | sed 's/^/  /'

# Everything is checked before anything is created or stopped: `up` against a
# running stack would recreate its containers.
project=$($COMPOSE config 2>/dev/null | sed -n 's/^name: //p' | head -n 1)
[[ -n $project ]] || die "could not read the compose project (does \$COMPOSE config work?)"
# Any image with sh and tar does for writing volumes; Chroma's is needed anyway.
helper=$($COMPOSE config --images 2>/dev/null | grep -m 1 '^chromadb/chroma') ||
  die "the compose file has no chromadb/chroma service"

volume() {
  docker volume ls -q \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.volume=$1"
}

existing=""
if [[ -n $($COMPOSE ps -q 2>/dev/null) ]]; then
  existing="is running"
elif [[ -n $(volume web_data) ]] &&
  docker run --rm -v "$(volume web_data):/v:ro" --entrypoint sh "$helper" -c 'test -s /v/web.db'; then
  existing="already has a web database"
fi
if [[ -n $existing ]]; then
  [[ $OVERWRITE == 1 ]] ||
    die "project $project $existing. Restore into a fresh stack, or set RESTORE_OVERWRITE=1 to replace its data"
  echo "  replacing the data in project $project"
  $COMPOSE stop >/dev/null
fi

# Containers and volumes, nothing started.
$COMPOSE up --no-start
web_volume=$(volume web_data)
chroma_volume=$(volume chroma_data)
[[ -n $web_volume && -n $chroma_volume ]] || die "project $project has no web_data or chroma_data volume"

# The web database: owned by whoever owns the volume's root (the web image
# creates /data for its non-root user), with any journal of the old one gone.
docker run --rm -i -v "$web_volume:/v" --entrypoint sh "$helper" -c '
  owner=$(stat -c %u:%g /v 2>/dev/null || echo 1001:1001)
  [ "$owner" = 0:0 ] && owner=1001:1001
  rm -f /v/web.db /v/web.db-wal /v/web.db-shm /v/web.db-journal
  cat > /v/web.db
  chown "$owner" /v/web.db
  chmod 600 /v/web.db
' <"$stage/web.db"
echo "  web.db restored"

# A volume from its tar: emptied first; tar keeps the recorded owners.
restore_volume() {
  local vol=$1 file=$2
  docker run --rm -i -v "$vol:/v" --entrypoint sh "$helper" -c '
    rm -rf /v/* /v/.[!.]* 2>/dev/null || true
    tar -xpf - -C /v
  ' <"$file"
}
restore_volume "$chroma_volume" "$stage/chroma.tar"
echo "  document index restored"

if [[ -f $stage/keycloak.tar ]]; then
  keycloak_volume=$(volume keycloak_data)
  [[ -n $keycloak_volume ]] ||
    die "the archive has Keycloak data: rerun with COMPOSE=\"docker compose --profile sso\""
  restore_volume "$keycloak_volume" "$stage/keycloak.tar"
  echo "  Keycloak data restored"
fi

$COMPOSE up -d --wait
echo "Restored. Sign in, then check your documents and chats are there."
