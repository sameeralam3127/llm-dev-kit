#!/usr/bin/env bash
# Load balancing and failover across the rag-service replicas, against a
# running stack.
#
#   docker compose up -d --build --wait
#   scripts/replica-failover-check.sh
#
# Kills one rag-service replica, checks the gateway still answers, and starts
# it again. Run it on a stack you can interrupt for a minute.
#
#   1. Requests through the gateway reach every replica.
#   2. With one replica killed, requests still succeed, and quickly: nginx
#      gives up connecting to the dead address after proxy_connect_timeout
#      (3s), retries on another replica (proxy_next_upstream), and drops the
#      dead address when it re-resolves the service name (every 10s). At most
#      MAX_FAILOVER_FAILURES of FAILOVER_REQUESTS may fail, and none may take
#      longer than SLOW_SECONDS.
#   3. After the replica starts again, nginx sends it traffic again, without
#      a reload.
#
# Which replica served a request is read from its own access log. Every
# request is tagged twice, so both log formats are covered: a query string
# (?probe=...), which plain uvicorn access lines show, and an X-Request-ID
# (<probe>-<n>), which the structured JSON access lines carry as
# correlation_id. The Docker healthcheck's own /health calls are never counted.
#
# COMPOSE sets the compose command, for a stack that is not the default one:
#   COMPOSE="docker compose -p other -f docker-compose.yml" BASE=http://127.0.0.1:8083 ...
# Needs bash, curl, docker and docker compose. No model is called.
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose}"
WAIT_SECONDS="${WAIT_SECONDS:-180}"
REQUESTS="${REQUESTS:-40}"
FAILOVER_REQUESTS="${FAILOVER_REQUESTS:-40}"
# One, because one request can lose a race. Only the first request sent to
# the dead address waits out the connect timeout: that timeout marks it failed
# (max_fails=1) and later requests skip it until DNS drops it. If nginx's DNS
# refresh changes the upstream while that one request waits, nginx does not
# retry it and answers 504, about 3s in 10s of the time. Requests here are
# sequential, so no second request can be caught the same way.
MAX_FAILOVER_FAILURES="${MAX_FAILOVER_FAILURES:-1}"
# Well above the 3s connect timeout, well below the 60s nginx default that
# made every request to a dead replica hang.
SLOW_SECONDS="${SLOW_SECONDS:-10}"
failures=0
victim=""

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

code() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$BASE$1" || true
}

# "<status> <whole seconds>" for one request.
# Optional second argument: an X-Request-ID to send.
timed() {
  curl -s -o /dev/null -w '%{http_code} %{time_total}\n' --max-time 20 \
    ${2:+-H "X-Request-ID: $2"} "$BASE$1" | sed 's/\..*//' || true
}

restore_victim() {
  if [[ -n $victim ]]; then
    docker start "$victim" >/dev/null 2>&1 || true
    victim=""
  fi
}
trap restore_victim EXIT

wait_for() {
  local what=$1
  shift
  local deadline=$((SECONDS + WAIT_SECONDS))
  until "$@"; do
    if ((SECONDS > deadline)); then
      echo "  FAIL  $what was not true within ${WAIT_SECONDS}s"
      return 1
    fi
    sleep 2
  done
}

# How many requests tagged with this probe id a container has logged.
# A plain uvicorn line names the path with its query string; a structured
# access line names only the correlation id, so either marks one request.
served() {
  docker logs "$1" 2>&1 | grep -E -c "probe=$2 |\"uvicorn\.access\".*\"correlation_id\": \"$2-[0-9]+\"" || true
}

# Sends n tagged requests; prints "<how many did not answer 200> <slowest, s>".
send() {
  local probe=$1 n=$2 i bad=0 slowest=0 h t
  for ((i = 0; i < n; i++)); do
    read -r h t < <(timed "/api/rag/health?probe=$probe" "$probe-$i")
    [[ $h == 200 ]] || bad=$((bad + 1))
    ((${t:-99} > slowest)) && slowest=${t:-99}
  done
  echo "$bad $slowest"
}

healthy() {
  [[ $(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null) == healthy ]]
}

gateway_up() { [[ $(code /api/rag/health) == 200 ]]; }

echo "Replica failover check against $BASE"
wait_for "the gateway answering /api/rag/health" gateway_up || exit 1

replicas=()
while read -r id; do [[ -n $id ]] && replicas+=("$id"); done < <($COMPOSE ps -q rag-service)
if ((${#replicas[@]} < 2)); then
  echo "  FAIL  needs at least 2 running rag-service replicas, found ${#replicas[@]}"
  exit 1
fi
name() { docker inspect -f '{{.Name}}' "$1" | sed 's#^/##'; }
echo "  ${#replicas[@]} replicas: $(for r in "${replicas[@]}"; do printf '%s ' "$(name "$r")"; done)"
run="$$-$RANDOM"

# 1. Load balancing: every replica serves some of the requests.
probe="lb-$run"
read -r bad _ < <(send "$probe" "$REQUESTS")
if ((bad == 0)); then pass "$REQUESTS requests answered 200"; else fail "$bad of $REQUESTS requests failed with every replica up"; fi
for r in "${replicas[@]}"; do
  n=$(served "$r" "$probe")
  if ((n > 0)); then pass "$(name "$r") served $n of $REQUESTS"; else fail "$(name "$r") served none of $REQUESTS"; fi
done

# 2. Failover: kill one replica, the rest keep answering.
victim=${replicas[0]}
survivors=("${replicas[@]:1}")
docker kill "$victim" >/dev/null
echo "  killed $(name "$victim")"
probe="down-$run"
read -r bad slowest < <(send "$probe" "$FAILOVER_REQUESTS")
if ((slowest < SLOW_SECONDS)); then
  pass "the slowest request took under $((slowest + 1))s with one replica down"
else
  fail "a request took ${slowest}s with one replica down (limit ${SLOW_SECONDS}s): nginx is waiting on the dead replica"
fi
if ((bad <= MAX_FAILOVER_FAILURES)); then
  pass "$bad of $FAILOVER_REQUESTS requests failed with one replica down (bound $MAX_FAILOVER_FAILURES)"
else
  fail "$bad of $FAILOVER_REQUESTS requests failed with one replica down (bound $MAX_FAILOVER_FAILURES)"
fi
total=0
for r in "${survivors[@]}"; do total=$((total + $(served "$r" "$probe"))); done
expected=$((FAILOVER_REQUESTS - bad))
if ((total == expected)); then
  pass "the surviving replicas served all $expected answered requests"
else
  fail "the surviving replicas logged $total of $expected answered requests"
fi

# 3. Recovery: start it again; nginx routes to it again without a reload.
docker start "$victim" >/dev/null
restarted=$victim
victim=""
echo "  started $(name "$restarted")"
if wait_for "$(name "$restarted") becoming healthy" healthy "$restarted"; then
  probe="back-$run"
  back_again() {
    send "$probe" 10 >/dev/null
    (($(served "$restarted" "$probe") > 0))
  }
  if wait_for "$(name "$restarted") receiving traffic again" back_again; then
    pass "$(name "$restarted") serves traffic again ($(served "$restarted" "$probe") requests)"
  else
    failures=$((failures + 1))
  fi
else
  failures=$((failures + 1))
fi

if ((failures > 0)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All checks passed"
