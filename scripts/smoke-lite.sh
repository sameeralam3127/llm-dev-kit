#!/usr/bin/env bash
# Smoke test for the v3 `lite` stack (`compose.lite.yml`) through `edge`.
# Verifies health, mandatory 401 authentication on `/v1` and `/api/v1`,
# sovereign egress isolation on the internal network, and no secret leaks in
# container environment metadata.
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose -f compose.lite.yml}"
WAIT_SECONDS="${WAIT_SECONDS:-60}"
failures=0

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

status() {
  local method=$1 path=$2
  shift 2
  curl -s -o /dev/null -w '%{http_code}' -X "$method" "$@" "$BASE$path"
}

expect() {
  local want=$1 what=$2 got=$3
  if [[ "$got" == "$want" ]]; then pass "$what ($got)"; else fail "$what: expected $want, got $got"; fi
}

echo "Smoke test against lite stack at $BASE"

# Wait for edge DNS cache (valid=10s) to pick up newly started web & core-api.
ready() {
  [[ "$(status GET /api/health)" == "200" ]] &&
    [[ "$(status GET /v1/models)" == "401" ]]
}
deadline=$((SECONDS + WAIT_SECONDS))
until ready; do
  if ((SECONDS > deadline)); then
    echo "  FAIL  the lite stack at $BASE was not ready within ${WAIT_SECONDS}s"
    exit 1
  fi
  sleep 2
done

expect 307 "signed-out visitors redirect to sign-in" "$(status GET /)"
expect 401 "/v1/models requires authentication" "$(status GET /v1/models)"
expect 401 "/api/v1/workspaces requires authentication" "$(status GET /api/v1/workspaces)"
expect 401 "/api/admin/overview requires session" "$(status GET /api/admin/overview)"
expect 200 "web health endpoint responds" "$(status GET /api/health)"

# Verify core-api rejects direct outbound network calls (internal: true network).
core_cid=$($COMPOSE ps -q core-api)
if [[ -n "$core_cid" ]]; then
  if docker exec "$core_cid" python -c \
    "import socket; s = socket.create_connection(('1.1.1.1', 443), timeout=2); s.close()" \
    2>/dev/null; then
    fail "core-api reached external IP despite internal: true network"
  else
    pass "core-api has no outbound internet route (internal: true)"
  fi
fi

# Verify model-gateway blocks cloud models in sovereign mode.
gw_cid=$($COMPOSE ps -q model-gateway)
if [[ -n "$gw_cid" ]]; then
  if docker exec "$gw_cid" python -c \
    "import urllib.request; r = urllib.request.urlopen('http://127.0.0.1:8010/health', timeout=3); assert b'\"sovereign_mode\":true' in r.read().replace(b' ', b'')" \
    2>/dev/null; then
    pass "model-gateway reports sovereign_mode=true"
  else
    fail "model-gateway sovereign_mode health check failed"
  fi
fi

# Verify no secret values appear in container inspect Env.
for svc in web core-api model-gateway ingest-worker postgres; do
  cid=$($COMPOSE ps -q "$svc")
  [[ -n "$cid" ]] || continue
  env_dump=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cid")
  if grep -qE '^(AUTH_SECRET|API_KEY_PEPPER|DATABASE_URL|MODEL_GATEWAY_TOKEN|WEB_SERVICE_TOKEN|CORE_API_TOKEN|INGEST_WORKER_TOKEN|POSTGRES_PASSWORD)=' <<<"$env_dump"; then
    fail "$svc exposes secret variable in container Env"
  else
    pass "$svc keeps secrets out of container Env"
  fi
done

if ((failures > 0)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All lite smoke checks passed"
