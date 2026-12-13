#!/usr/bin/env bash
# Prove a backup restores: back up a running stack, restore the archive into a
# throwaway second stack, and compare them.
#
#   docker compose up -d --wait
#   RESTORE_CHECK_SEED=1 scripts/restore-check.sh       # a fresh, disposable stack
#   CHECK_EMAIL=you@example.com CHECK_PASSWORD_FILE=pw scripts/restore-check.sh
#
# Passes when, on the restored stack:
#   1. a known account signs in with its password, and
#   2. the user, chat and indexed chunk counts match the original's.
#
# The account: with RESTORE_CHECK_SEED=1 the script first adds a throwaway
# user, a chat and one indexed chunk to the source stack, so use that only on
# a stack whose data does not matter (CI's). Otherwise pass an existing account
# with CHECK_EMAIL and CHECK_PASSWORD_FILE (a file holding only the password),
# and the source stack is only read; Chroma pauses for a few seconds while it
# is copied, as with scripts/backup.sh.
#
# The second stack is project $RESTORE_CHECK_PROJECT on 127.0.0.1:$RESTORE_CHECK_PORT
# with its own network and volumes, and is removed afterwards with its volumes
# and images (RESTORE_CHECK_KEEP=1 keeps it). It reads the same .env as the
# source, so it shares AUTH_SECRET; RESTORE_CHECK_ENV_FILE names another env
# file for both. No model is called.
#
# COMPOSE and BASE describe the source stack, as for the other scripts.
# Needs bash, curl, tar, docker and docker compose.
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose}"
PROJECT="${RESTORE_CHECK_PROJECT:-llm-dev-kit-restore-check}"
PORT="${RESTORE_CHECK_PORT:-8091}"
ENV_FILE="${RESTORE_CHECK_ENV_FILE:-}"
SEED="${RESTORE_CHECK_SEED:-0}"
KEEP="${RESTORE_CHECK_KEEP:-0}"
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
umask 077

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }
die() { printf '  FAIL  %s\n' "$1"; exit 1; }

work=$(mktemp -d)
target_base="http://127.0.0.1:$PORT"
cat >"$work/override.yml" <<EOF
services:
  nginx:
    ports: !override
      - "127.0.0.1:$PORT:80"
networks:
  default:
    name: $PROJECT-network
EOF
target="docker compose -p $PROJECT -f $root/docker-compose.yml -f $work/override.yml"
[[ -n $ENV_FILE ]] && target="$target --env-file $ENV_FILE"

cleanup() {
  if [[ $KEEP != 1 ]]; then
    $target down -v --rmi local >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

# "users=N chats=N chunks=N" for a stack.
counts() {
  local compose=$1 db chunks
  db=$($compose exec -T web node --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync("/data/web.db", { readOnly: true });
    const n = (t) => db.prepare("SELECT count(*) AS n FROM \"" + t + "\"").get().n;
    process.stdout.write("users=" + n("User") + " chats=" + n("Chat") + "\n");
  ')
  chunks=$($compose exec -T rag-service python -c '
import os, chromadb
client = chromadb.HttpClient(host=os.environ.get("CHROMA_HOST", "chroma"), port=int(os.environ.get("CHROMA_PORT", "8000")))
print(sum(c.count() for c in client.list_collections()))
')
  echo "$db chunks=$chunks"
}

# Sign in with the password form's own flow; prints the session's email.
sign_in() {
  local base=$1 jar=$work/cookies-$RANDOM csrf
  csrf=$(curl -s -c "$jar" -b "$jar" "$base/api/auth/csrf" | sed -n 's/.*"csrfToken":"\([^"]*\)".*/\1/p')
  [[ -n $csrf ]] || return 1
  curl -s -o /dev/null -c "$jar" -b "$jar" -X POST "$base/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$CHECK_EMAIL" \
    --data-urlencode "password@$CHECK_PASSWORD_FILE" --data-urlencode "json=true"
  curl -s -b "$jar" "$base/api/auth/session" | sed -n 's/.*"email":"\([^"]*\)".*/\1/p'
  cp "$jar" "$work/last-session"
}

# Until the web app answers its real sign-in page (nginx shows a "starting"
# page before that), registering or signing in would fail.
wait_ready() {
  local base=$1
  for _ in $(seq 1 90); do
    curl -s "$base/login" | grep -q '<title>Sign in' && return 0
    sleep 2
  done
  return 1
}

echo "Restore check: $BASE -> $target_base (project $PROJECT)"
wait_ready "$BASE" || die "the source stack at $BASE is not answering"

if [[ $SEED == 1 ]]; then
  suffix=$(date +%s)$RANDOM
  CHECK_EMAIL="restore-$suffix@example.test"
  CHECK_PASSWORD_FILE=$work/password
  printf 'Restore-%s-%s' "$suffix" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >"$CHECK_PASSWORD_FILE"
  body=$(printf '{"name":"Restore check","email":"%s","password":"%s"}' "$CHECK_EMAIL" "$(cat "$CHECK_PASSWORD_FILE")")
  [[ $(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register" \
    -H 'Content-Type: application/json' --data-binary @- <<<"$body") == 201 ]] || die "could not register the seed account"
  [[ $(sign_in "$BASE") == "$CHECK_EMAIL" ]] || die "the seed account could not sign in to the source"
  [[ $(curl -s -o /dev/null -w '%{http_code}' -b "$work/last-session" -X POST "$BASE/api/chats" \
    -H 'Content-Type: application/json' -d '{"title":"Restore check"}') == 201 ]] || die "could not create the seed chat"
  $COMPOSE exec -T rag-service python -c '
import os, sys, chromadb
client = chromadb.HttpClient(host=os.environ.get("CHROMA_HOST", "chroma"), port=int(os.environ.get("CHROMA_PORT", "8000")))
col = client.get_or_create_collection("documents")
sample = col.peek(limit=1)
embs = sample.get("embeddings") if sample else None
dim = len(embs[0]) if embs is not None and len(embs) > 0 else 3
col.upsert(
    ids=["restore-check-" + sys.argv[1]],
    embeddings=[[0.1] * dim],
    documents=["A chunk the restore check indexed."],
    metadatas=[{"document_id": "restore-check", "source": "restore-check"}],
)' "$suffix" || die "could not index the seed chunk"
  pass "seeded a user, a chat and a chunk on the source"
fi
[[ -n ${CHECK_EMAIL:-} && -r ${CHECK_PASSWORD_FILE:-/nonexistent} ]] ||
  die "set RESTORE_CHECK_SEED=1, or CHECK_EMAIL and CHECK_PASSWORD_FILE for an existing account"

before=$(counts "$COMPOSE")
echo "  source:   $before"

if ! BACKUP_DIR=$work/backups COMPOSE="$COMPOSE" "$here/backup.sh" 2>&1 | sed 's/^/  | /'; then
  die "the backup failed"
fi
archive=$(ls "$work"/backups/llm-dev-kit-*.tar.gz)
if [[ $(stat -c %a "$archive" 2>/dev/null || stat -f %Lp "$archive") == 600 ]]; then
  pass "the archive is readable by its owner only"
else
  fail "the archive is not mode 600"
fi
if tar -tzf "$archive" | grep -q '\.env'; then
  fail "the archive contains an env file"
else
  pass "the archive holds no .env"
fi

if ! WEB_PUBLIC_URL=$target_base COMPOSE="$target" "$here/restore.sh" "$archive" 2>&1 | sed 's/^/  | /'; then
  die "the restore failed"
fi

after=$(counts "$target")
echo "  restored: $after"
if [[ $after == "$before" ]]; then pass "user, chat and chunk counts match"; else fail "counts differ: $before before, $after after"; fi

wait_ready "$target_base" || die "the restored stack at $target_base is not answering"
signed_in=$(sign_in "$target_base" || true)
if [[ $signed_in == "$CHECK_EMAIL" ]]; then pass "the account signs in to the restored stack"; else fail "the account could not sign in to the restored stack"; fi

if ((failures > 0)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All checks passed"
