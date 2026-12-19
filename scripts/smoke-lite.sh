#!/usr/bin/env bash
# Smoke test for the v3 `lite` stack (`compose.lite.yml`) through `edge`.
# Verifies health, mandatory 401 authentication on `/v1` and `/api/v1`,
# sovereign egress isolation on the internal network (including model-gateway
# unless SMOKE_ALLOW_EGRESS=1), and no secret leaks in container environment
# metadata.
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose -f compose.lite.yml}"
WAIT_SECONDS="${WAIT_SECONDS:-60}"
SMOKE_ALLOW_EGRESS="${SMOKE_ALLOW_EGRESS:-0}"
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

# Verify an isolated service sits strictly on internal: true networks and
# cannot resolve external DNS or reach external IPs.
check_no_egress() {
  local svc=$1
  local cid nets net internal found_net=0 rc=0
  cid=$($COMPOSE ps -q "$svc")
  if [[ -z "$cid" ]]; then
    fail "$svc container is not running (cannot verify egress isolation)"
    return
  fi

  nets=$(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$cid")
  if [[ -z "$nets" ]]; then
    fail "$svc has no attached Docker networks to inspect"
  else
    while IFS= read -r net; do
      [[ -n "$net" ]] || continue
      found_net=1
      internal=$(docker network inspect --format '{{.Internal}}' "$net")
      if [[ "$internal" == "true" ]]; then
        pass "$svc network '$net' has Internal=true"
      else
        fail "$svc network '$net' expected Internal=true, got '$internal'"
      fi
    done <<<"$nets"
    if ((found_net == 0)); then
      fail "$svc has no attached Docker networks to inspect"
    fi
  fi

  rc=0
  docker exec "$cid" python -c \
    "import socket, sys
try:
    socket.getaddrinfo('example.com', 443)
except OSError:
    sys.exit(0)
sys.exit(42)" >/dev/null 2>&1 || rc=$?
  if ((rc == 0)); then
    pass "$svc cannot resolve external DNS (internal: true)"
  elif ((rc == 42)); then
    fail "$svc resolved external DNS despite internal: true network"
  else
    fail "$svc DNS egress probe failed unexpectedly (exit $rc)"
  fi

  rc=0
  docker exec "$cid" python -c \
    "import socket, sys
try:
    s = socket.create_connection(('1.1.1.1', 443), timeout=2)
    s.close()
except OSError:
    sys.exit(0)
sys.exit(42)" >/dev/null 2>&1 || rc=$?
  if ((rc == 0)); then
    pass "$svc has no outbound TCP route (internal: true)"
  elif ((rc == 42)); then
    fail "$svc reached external IP despite internal: true network"
  else
    fail "$svc TCP egress probe failed unexpectedly (exit $rc)"
  fi
}

check_gateway_refuses() {
  local core_cid=$1 model=$2 got="" rc=0
  got=$(docker exec "$core_cid" python -c \
    "import json, pathlib, sys, urllib.error, urllib.request
token = pathlib.Path('/run/secrets/MODEL_GATEWAY_TOKEN').read_text().strip()
payload = json.dumps({
    'model': sys.argv[1],
    'messages': [{'role': 'user', 'content': 'ping'}],
    'stream': True,
}).encode()
req = urllib.request.Request(
    'http://model-gateway:8010/chat',
    data=payload,
    headers={
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json',
        'X-On-Behalf-Of': 'smoke-test',
        'X-Workspace-Id': '00000000-0000-0000-0000-000000000000',
    },
    method='POST',
)
try:
    with urllib.request.urlopen(req, timeout=5) as resp:
        print(resp.status)
except urllib.error.HTTPError as exc:
    print(exc.code)" "$model" 2>&1) || rc=$?
  if ((rc != 0)); then
    fail "model-gateway refusal probe for '$model' failed (exit $rc): $got"
  elif [[ "$got" == "403" ]]; then
    pass "model-gateway refuses '$model' in sovereign mode (403)"
  else
    fail "model-gateway refusal probe for '$model': expected 403, got '$got'"
  fi
}

check_no_egress core-api
check_no_egress ingest-worker
if [[ "$SMOKE_ALLOW_EGRESS" == "1" ]]; then
  printf '  skip  model-gateway no-egress check (SMOKE_ALLOW_EGRESS=1)\n'
else
  check_no_egress model-gateway
fi

# Verify model-gateway reports sovereign_mode=true and refuses cloud models.
gw_cid=$($COMPOSE ps -q model-gateway)
if [[ -z "$gw_cid" ]]; then
  fail "model-gateway container is not running (cannot verify sovereign_mode)"
elif docker exec "$gw_cid" python -c \
  "import urllib.request; r = urllib.request.urlopen('http://127.0.0.1:8010/health', timeout=3); assert b'\"sovereign_mode\":true' in r.read().replace(b' ', b'')" \
  2>/dev/null; then
  pass "model-gateway reports sovereign_mode=true"
else
  fail "model-gateway sovereign_mode health check failed"
fi

core_cid=$($COMPOSE ps -q core-api)
if [[ -n "$core_cid" && -n "$gw_cid" ]]; then
  check_gateway_refuses "$core_cid" "openai/gpt-4o"
  check_gateway_refuses "$core_cid" "llama3.1-cloud"
fi

# Verify no secret values appear in container inspect Env (including exited core-migrate).
secret_env_re='^(AUTH_SECRET|API_KEY_PEPPER|DATABASE_URL|MIGRATION_DATABASE_URL|CORE_API_DB_PASSWORD|INGEST_WORKER_DB_PASSWORD|MODEL_GATEWAY_DB_PASSWORD|WEB_DB_PASSWORD|MODEL_GATEWAY_TOKEN|WEB_SERVICE_TOKEN|CORE_API_TOKEN|INGEST_WORKER_TOKEN|POSTGRES_PASSWORD)='
for svc in edge web core-migrate core-api model-gateway ingest-worker postgres; do
  cids=$($COMPOSE ps -a -q "$svc")
  if [[ -z "$cids" ]]; then
    if [[ "$svc" == "core-migrate" ]]; then
      printf '  skip  %s (one-shot container not present)\n' "$svc"
    else
      fail "$svc container is missing (cannot verify secret-free Env)"
    fi
    continue
  fi
  leaked=0
  while IFS= read -r cid; do
    [[ -n "$cid" ]] || continue
    env_dump=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cid")
    if grep -qE "$secret_env_re" <<<"$env_dump"; then
      leaked=1
    fi
  done <<<"$cids"
  if ((leaked > 0)); then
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
