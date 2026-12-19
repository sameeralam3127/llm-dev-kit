#!/usr/bin/env bash
# Prove an encrypted v3 `lite` backup survives a full stack wipe and restore:
# back up Postgres with AES-256 encryption, wipe the running stack (keeping
# ./secrets/), restore from the encrypted archive, verify exact table counts,
# sign in as the restored admin, and confirm RAG still cites the original
# uploaded document phrase.
#
#   E2E_CREDENTIALS_OUT=/tmp/creds.json python3 tests/e2e/run-lite-journey.py
#   RESTORE_CHECK_CREDENTIALS=/tmp/creds.json scripts/restore-lite-check.sh
#
# Environment:
#   RESTORE_CHECK_CREDENTIALS  Required path to JSON with email, password, phrase
#   BASE                       Lite edge base URL (default: http://127.0.0.1:8080)
#   COMPOSE                    Compose command (default: docker compose -p llm-dev-kit-lite -f compose.lite.yml)
#   POSTGRES_DB                Postgres database name (default: llm_dev_kit)
#   POSTGRES_USER              Postgres superuser name (default: postgres)
#
# Needs bash, curl, openssl, python3, docker and docker compose.
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose -p llm-dev-kit-lite -f compose.lite.yml}"
CREDENTIALS_FILE="${RESTORE_CHECK_CREDENTIALS:-}"
POSTGRES_DB="${POSTGRES_DB:-llm_dev_kit}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
here=$(cd "$(dirname "$0")" && pwd)
umask 077

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }
die() { printf '  FAIL  %s\n' "$1"; exit 1; }

[[ -n $CREDENTIALS_FILE && -r $CREDENTIALS_FILE ]] ||
  die "set RESTORE_CHECK_CREDENTIALS to a readable JSON file written by tests/e2e/run-lite-journey.py"
command -v openssl >/dev/null 2>&1 || die "openssl is required"
command -v python3 >/dev/null 2>&1 || die "python3 is required"

# Validate the credentials file early without printing its contents.
python3 - "$CREDENTIALS_FILE" <<'PY' || die "RESTORE_CHECK_CREDENTIALS must be JSON containing non-empty email, password, and phrase"
import json, sys
with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
for key in ("email", "password", "phrase"):
    val = data.get(key)
    if not isinstance(val, str) or not val:
        raise SystemExit(1)
PY

read -r -a compose_cmd <<< "$COMPOSE"

work=$(mktemp -d)
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

pg_exec() {
  # shellcheck disable=SC2016 # Expanded inside the postgres container, not the host shell.
  "${compose_cmd[@]}" exec -T postgres sh -c \
    'PGPASSWORD="$(cat /run/secrets/POSTGRES_PASSWORD)" exec "$@"' _ "$@"
}

counts() {
  local users workspaces documents blobs chunks
  users=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT count(*) FROM app."User"')
  workspaces=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT count(*) FROM core.workspaces')
  documents=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT count(*) FROM core.documents')
  blobs=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT count(*) FROM core.document_blobs')
  chunks=$(pg_exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc 'SELECT count(*) FROM core.chunks')
  echo "users=$users workspaces=$workspaces documents=$documents blobs=$blobs chunks=$chunks"
}

file_mode() {
  stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"
}

wait_ready() {
  local health_code models_code
  for _ in $(seq 1 90); do
    health_code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health" || true)
    models_code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v1/models" || true)
    if [[ $health_code == 200 && $models_code == 401 ]]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

echo "Lite restore check: $BASE"
wait_ready || die "the lite stack at $BASE is not answering (/api/health=200, /v1/models=401)"

before=$(counts)
echo "  pre-wipe: $before"

passphrase=$(openssl rand -hex 24)
if ! BACKUP_DIR="$work/backups" BACKUP_PASSPHRASE="$passphrase" COMPOSE="$COMPOSE" \
  "$here/backup-lite.sh" 2>&1 | sed 's/^/  | /'; then
  die "encrypted backup-lite.sh failed"
fi

shopt -s nullglob
archives=("$work"/backups/llm-dev-kit-lite-*.dump.enc)
shopt -u nullglob
(( ${#archives[@]} == 1 )) ||
  die "expected exactly one .dump.enc archive in $work/backups, found ${#archives[@]}"
archive="${archives[0]}"
sidecar="$archive.sha256"

[[ -f $sidecar ]] || die "missing .sha256 sidecar next to $archive"
if [[ $(file_mode "$archive") == 600 && $(file_mode "$sidecar") == 600 ]]; then
  pass "encrypted archive and .sha256 sidecar are mode 600"
else
  fail "expected mode 600 on archive ($(file_mode "$archive")) and sidecar ($(file_mode "$sidecar"))"
fi

if ! COMPOSE="$COMPOSE" "$here/wipe.sh" --yes 2>&1 | sed 's/^/  | /'; then
  die "wipe.sh --yes failed"
fi
pass "wiped running lite stack (containers, networks, volumes)"

if ! BACKUP_PASSPHRASE="$passphrase" COMPOSE="$COMPOSE" \
  "$here/restore-lite.sh" "$archive" 2>&1 | sed 's/^/  | /'; then
  die "restore-lite.sh failed"
fi

after=$(counts)
echo "  restored: $after"
if [[ $after == "$before" ]]; then
  pass "post-restore counts match pre-wipe counts exactly"
else
  fail "counts differ: $before before wipe, $after after restore"
fi

wait_ready || die "the restored lite stack at $BASE is not answering (/api/health=200, /v1/models=401)"
pass "restored stack answers /api/health (200) and /v1/models (401)"

if python3 - "$BASE" "$CREDENTIALS_FILE" <<'PY'; then
import http.cookiejar
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

base_url = sys.argv[1].rstrip("/")
with open(sys.argv[2], encoding="utf-8") as fh:
    creds = json.load(fh)
email = creds["email"]
password = creds["password"]
phrase = creds["phrase"]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    urllib.request.HTTPCookieProcessor(jar),
    NoRedirect(),
)


def request(method, path, *, data=None, headers=None, timeout=30):
    req = urllib.request.Request(
        f"{base_url}{path}",
        data=data,
        headers=headers or {},
        method=method,
    )
    try:
        with opener.open(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


status, body = request("GET", "/api/auth/csrf")
if status != 200:
    raise SystemExit(f"GET /api/auth/csrf failed ({status}): {body}")
csrf = json.loads(body)["csrfToken"]

form = urllib.parse.urlencode(
    {
        "csrfToken": csrf,
        "email": email,
        "password": password,
        "callbackUrl": f"{base_url}/",
    }
).encode("utf-8")
status, body = request(
    "POST",
    "/api/auth/callback/credentials",
    data=form,
    headers={"Content-Type": "application/x-www-form-urlencoded"},
)
if status not in {200, 302, 303}:
    raise SystemExit(f"Sign-in failed ({status}): {body}")

status, body = request("GET", "/api/auth/session")
if status != 200:
    raise SystemExit(f"GET /api/auth/session failed ({status}): {body}")
session = json.loads(body)
session_email = (session.get("user") or {}).get("email")
if session_email != email:
    raise SystemExit(f"Expected restored session email {email!r}, got {session!r}")

status, body = request(
    "POST",
    "/api/chats",
    data=b"{}",
    headers={"Content-Type": "application/json"},
)
if status not in {200, 201}:
    raise SystemExit(f"POST /api/chats failed ({status}): {body}")
chat_id = json.loads(body)["data"]["id"]

chat_payload = json.dumps(
    {
        "chatId": chat_id,
        "intent": "send",
        "content": "What is the test phrase in the uploaded document?",
    }
).encode("utf-8")
status, body = request(
    "POST",
    "/api/chat",
    data=chat_payload,
    headers={"Content-Type": "application/json"},
    timeout=120,
)
if status != 200:
    raise SystemExit(f"POST /api/chat failed ({status}): {body}")

frames = [
    json.loads(line[6:]) for line in body.splitlines() if line.startswith("data: ")
]
deltas = [f for f in frames if f.get("type") == "delta"]
done_frames = [f for f in frames if f.get("type") == "done"]
if not deltas or not done_frames or done_frames[-1].get("truncated"):
    raise SystemExit(f"Chat stream did not complete cleanly: {frames}")

sources = [
    src
    for frame in frames
    if frame.get("type") == "sources"
    for src in (frame.get("sources") or [])
]
if not any(phrase in (src.get("snippet") or "") for src in sources):
    raise SystemExit(
        f"Expected restored phrase in sources, got: {sources} (frames={frames})"
    )
PY
  pass "restored admin signs in and RAG cites the original document phrase"
else
  fail "post-restore sign-in or RAG citation verification failed"
fi

if ((failures > 0)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All lite restore checks passed"
