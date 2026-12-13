#!/usr/bin/env bash
# One command from a fresh clone to a cited answer.
#
#   make quickstart            (or scripts/quickstart.sh)
#
# 1. Checks Docker, Compose, Ollama and the two models, and names the fix for
#    whatever is missing.
# 2. Writes .env from .env.example with a generated AUTH_SECRET, only if there
#    is no .env yet. An existing .env is never changed.
# 3. Starts the stack and waits until the web app really answers.
# 4. Signs up a throwaway account, uploads samples/quickstart.pdf, asks a
#    question whose answer is only in that PDF, and prints the answer with its
#    sources.
# 5. Prints how long each step took.
#
# It adds that account and the sample document to the stack it talks to, so
# run it on a new instance, not one your team uses. The account's password is
# random and never shown; the API key it makes is revoked at the end.
#
# Settings, all optional:
#   QUICKSTART_ENV_FILE   the env file to create and read (default: .env)
#   QUICKSTART_PULL=1     pull a missing model instead of stopping
#   QUICKSTART_OLLAMA_URL Ollama as seen from this machine (default: derived
#                         from OLLAMA_HOST in the env file, else localhost)
#   COMPOSE, BASE         the compose command and the gateway URL, as for the
#                         other scripts, for a stack that is not the default:
#     COMPOSE="docker compose -p other -f docker-compose.yml -f ports.yml" \
#       BASE=http://127.0.0.1:8083 scripts/quickstart.sh
# Needs bash, curl, docker and docker compose. Never prints a secret.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
BASE="${BASE:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose}"
ENV_FILE="${QUICKSTART_ENV_FILE:-$root/.env}"
PULL="${QUICKSTART_PULL:-0}"
SAMPLE="$root/samples/quickstart.pdf"
QUESTION="When was the Lantern Rock lighthouse first lit?"
EXPECTED="1897"
umask 077

step() { printf '\n==> %s\n' "$1"; }
ok() { printf '  ok    %s\n' "$1"; }
note() { printf '  note  %s\n' "$1"; }
# A failure with the one thing to do about it.
die() {
  printf '\n  STOP  %s\n' "$1" >&2
  shift
  for line in "$@"; do printf '        %s\n' "$line" >&2; done
  exit 1
}

# Seconds, with a fraction where the shell can give one (bash 5).
now() {
  if [[ -n ${EPOCHREALTIME:-} ]]; then echo "${EPOCHREALTIME/,/.}"; else date +%s; fi
}
since() { awk -v a="$1" -v b="$(now)" 'BEGIN { printf "%.1f", b - a }'; }

# A value from the env file, or empty.
env_value() {
  [[ -f $ENV_FILE ]] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed 's/^"\(.*\)"$/\1/'
}

work=$(mktemp -d)
key_id=""
cleanup() {
  if [[ -n $key_id && -f $work/cookies ]]; then
    curl -s -o /dev/null -b "$work/cookies" -X DELETE "$BASE/api/keys/$key_id" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

started=$(now)
pull_time=""

# ---------------------------------------------------------------- prerequisites
step "Checking prerequisites"
command -v docker >/dev/null 2>&1 ||
  die "Docker is not installed." "Install Docker Desktop or Docker Engine: https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 ||
  die "Docker is installed but not running." \
    "Start Docker Desktop (macOS, Windows), or run: sudo systemctl start docker (Linux)," \
    "then run this again."
docker compose version >/dev/null 2>&1 ||
  die "Docker Compose v2 is missing (the 'docker compose' command)." \
    "Update Docker Desktop, or install the plugin: https://docs.docker.com/compose/install/"
ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null) with Compose $(docker compose version --short 2>/dev/null)"
command -v curl >/dev/null 2>&1 || die "curl is missing." "Install curl with your package manager."
[[ -f $SAMPLE ]] || die "The sample document is missing: $SAMPLE" "Run: python3 samples/make_quickstart_pdf.py"

chat_model=$(env_value DEFAULT_CHAT_MODEL)
chat_model=${chat_model:-llama3.1}
embed_model=$(env_value DEFAULT_EMBEDDING_MODEL)
embed_model=${embed_model:-nomic-embed-text}
ollama_host=$(env_value OLLAMA_HOST)
ollama_host=${ollama_host:-http://host.docker.internal:11434}

if [[ $ollama_host == *"//ollama:"* ]]; then
  # The ollama profile: Ollama runs in Compose, so there is nothing to reach
  # from here before the stack starts.
  note "OLLAMA_HOST points at the ollama Compose service; skipping the host check."
  note "Start the stack with --profile ollama and pull $chat_model and $embed_model in it."
else
  # The containers reach the host as host.docker.internal; this script is on it.
  ollama_url=${QUICKSTART_OLLAMA_URL:-${ollama_host//host.docker.internal/127.0.0.1}}
  tags=$(curl -s --max-time 5 "$ollama_url/api/tags" || true)
  [[ $tags == *'"models"'* ]] ||
    die "Ollama is not answering at $ollama_url." \
      "Install it from https://ollama.com/download and start it (open the app, or run: ollama serve)." \
      "If it runs elsewhere, set OLLAMA_HOST in $ENV_FILE to the address the containers can reach."
  ok "Ollama answers at $ollama_url"

  has_model() {
    local name=$1
    [[ $name == *:* ]] || name="$name:latest"
    [[ $tags == *"\"name\":\"$name\""* ]]
  }
  for model in "$chat_model" "$embed_model"; do
    if has_model "$model"; then
      ok "model $model is present"
    elif [[ $PULL == 1 ]]; then
      echo "  pulling $model (the first time, this is the slow part)..."
      t=$(now)
      curl -s --fail --max-time 7200 "$ollama_url/api/pull" \
        -d "{\"model\":\"$model\",\"stream\":false}" >/dev/null ||
        die "Pulling $model failed." "Try it by hand: ollama pull $model"
      pull_time=$(awk -v a="${pull_time:-0}" -v b="$(since "$t")" 'BEGIN { printf "%.1f", a + b }')
      tags=$(curl -s --max-time 5 "$ollama_url/api/tags" || true)
      ok "pulled $model"
    else
      die "The model $model is not pulled yet." \
        "Run: ollama pull $model" \
        "(or run this again with QUICKSTART_PULL=1 to pull it for you)"
    fi
  done
fi

# ---------------------------------------------------------------- configuration
step "Configuration"
if [[ -f $ENV_FILE ]]; then
  [[ -n $(env_value AUTH_SECRET) ]] ||
    die "$ENV_FILE exists but has no AUTH_SECRET." \
      "Add one: echo \"AUTH_SECRET=\$(openssl rand -base64 32)\" >> $ENV_FILE"
  ok "using the existing $ENV_FILE (left as it is)"
else
  secret=$(openssl rand -base64 32 2>/dev/null || head -c 32 /dev/urandom | base64)
  sed "s|^AUTH_SECRET=.*|AUTH_SECRET=$secret|" "$root/.env.example" >"$ENV_FILE"
  unset secret
  chmod 600 "$ENV_FILE"
  ok "wrote $ENV_FILE with a generated AUTH_SECRET (mode 600)"
fi
[[ $(env_value ALLOW_REGISTRATION) != false ]] ||
  die "Registration is closed (ALLOW_REGISTRATION=false), so the quick start cannot make its account." \
    "Run it on a new instance, or set ALLOW_REGISTRATION=true for the run."

# ---------------------------------------------------------------- start
step "Starting the stack (the first build takes a few minutes)"
t=$(now)
if ! $COMPOSE up -d --build --wait >"$work/up.log" 2>&1; then
  tail -n 15 "$work/up.log" | sed 's/^/  | /' >&2
  if grep -qiE 'port is already allocated|address already in use' "$work/up.log"; then
    die "The gateway's port is taken by another program." \
      "Find it with: lsof -i :8080 (macOS, Linux), then stop it and run this again."
  fi
  die "The stack did not start." "See which service failed: $COMPOSE ps, then: $COMPOSE logs <service>"
fi
# nginx shows a "starting" page until the web app answers its sign-in page.
for _ in $(seq 1 90); do
  curl -s --max-time 5 "$BASE/login" | grep -q '<title>Sign in' && break
  sleep 2
done
curl -s --max-time 5 "$BASE/login" | grep -q '<title>Sign in' ||
  die "The stack is up but $BASE does not answer with the sign-in page." "Check: $COMPOSE logs web nginx"
startup_time=$(since "$t")
ok "ready at $BASE in ${startup_time}s"

# ---------------------------------------------------------------- account
step "Signing up a throwaway account"
suffix=$(date +%s)$RANDOM
email="quickstart-$suffix@example.test"
printf 'Qs-%s-%s' "$suffix" "$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')" >"$work/password"
body=$(printf '{"name":"Quick start","email":"%s","password":"%s"}' "$email" "$(cat "$work/password")")
code=$(curl -s -o "$work/register.json" -w '%{http_code}' -X POST "$BASE/api/auth/register" \
  -H 'Content-Type: application/json' --data-binary @- <<<"$body")
unset body
case $code in
  201) ;;
  403) die "Registration is closed on $BASE." "Set ALLOW_REGISTRATION=true, or run this on a new instance." ;;
  429) die "Too many sign-ups from this address in the last hour." "Wait, then run this again." ;;
  *) die "Signing up failed with HTTP $code." "Check: $COMPOSE logs web" ;;
esac
csrf=$(curl -s -c "$work/cookies" -b "$work/cookies" "$BASE/api/auth/csrf" |
  sed -n 's/.*"csrfToken":"\([^"]*\)".*/\1/p')
curl -s -o /dev/null -c "$work/cookies" -b "$work/cookies" -X POST "$BASE/api/auth/callback/credentials" \
  --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$email" \
  --data-urlencode "password@$work/password" --data-urlencode "json=true"
rm -f "$work/password"
[[ $(curl -s -b "$work/cookies" "$BASE/api/auth/session") == *"\"$email\""* ]] ||
  die "The new account could not sign in." "Check: $COMPOSE logs web"
created=$(curl -s -b "$work/cookies" -X POST "$BASE/api/keys" \
  -H 'Content-Type: application/json' -d '{"name":"quickstart"}')
key=$(sed -n 's/.*"key":"\(sk-ldk-[^"]*\)".*/\1/p' <<<"$created")
key_id=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$created")
unset created
[[ -n $key ]] || die "Could not create an API key for the account." "Check: $COMPOSE logs web"
printf 'Authorization: Bearer %s\n' "$key" >"$work/auth-header"
unset key
ok "signed up $email and made a temporary API key"

# ---------------------------------------------------------------- ingest
step "Uploading samples/quickstart.pdf"
t=$(now)
code=$(curl -s -o "$work/ingest.json" -w '%{http_code}' --max-time 300 -H @"$work/auth-header" \
  -F "file=@$SAMPLE;type=application/pdf" "$BASE/api/rag/ingest/pdf")
ingest_time=$(since "$t")
if [[ $code != 200 ]]; then
  sed 's/^/  | /' "$work/ingest.json" >&2
  echo >&2
  die "The upload failed with HTTP $code." \
    "Embedding needs $embed_model in Ollama: check ollama list, and $COMPOSE logs rag-service llm-service"
fi
ok "indexed $(sed -n 's/.*"chunks":\([0-9]*\).*/\1/p' "$work/ingest.json") chunk(s) in ${ingest_time}s"

# ---------------------------------------------------------------- answer
step "Asking: $QUESTION"
t=$(now)
code=$(curl -s -o "$work/answer.json" -w '%{http_code}' --max-time 600 -H @"$work/auth-header" \
  -H 'Content-Type: application/json' \
  -d "{\"message\":\"$QUESTION\"}" "$BASE/api/rag/chat")
answer_time=$(since "$t")
if [[ $code != 200 ]]; then
  sed 's/^/  | /' "$work/answer.json" >&2
  echo >&2
  die "Asking failed with HTTP $code." \
    "The answer needs $chat_model in Ollama: check ollama list, and $COMPOSE logs llm-service"
fi

# Pretty-print the JSON answer with the Python already in rag-service, so this
# script needs no jq or Python on the host. Exit 3: the sample was not among
# the sources; exit 4: the answer does not state the expected fact.
verdict=0
$COMPOSE exec -T rag-service python -c '
import json, sys, textwrap
expected = sys.argv[1]
data = json.load(sys.stdin)
answer = data.get("response", "").strip()
sources = data.get("sources", [])
print()
print(textwrap.fill(answer, 78, initial_indent="  ", subsequent_indent="  "))
print()
print("  Sources (" + data.get("model", "?") + ("; cached" if data.get("cached") else "") + "):")
for number, source in enumerate(sources, start=1):
    text = " ".join(source.split())
    print(textwrap.fill(text[:300] + ("..." if len(text) > 300 else ""), 78,
                        initial_indent=f"  [{number}] ", subsequent_indent="      "))
if not any(expected in s for s in sources):
    sys.exit(3)
if expected not in answer:
    sys.exit(4)
' "$EXPECTED" <"$work/answer.json" || verdict=$?
echo
case $verdict in
  0) ok "the answer states $EXPECTED and cites the sample document" ;;
  3) die "The sample document was not among the sources, so the answer is not grounded in it." \
    "Check the upload above, and: $COMPOSE logs rag-service" ;;
  4) note "the sources hold the fact, but $chat_model's answer did not state $EXPECTED; a larger model answers better" ;;
  *) die "Could not read the answer." "Raw response: $work/answer.json" ;;
esac

# ---------------------------------------------------------------- summary
total=$(since "$started")
step "Time to first cited answer: ${total}s"
[[ -n $pull_time ]] && printf '  model pull  %6ss\n' "$pull_time"
printf '  startup     %6ss   (docker compose up --build --wait, until sign-in answers)\n' "$startup_time"
printf '  upload      %6ss   (extract, chunk, embed, store)\n' "$ingest_time"
printf '  answer      %6ss   (embed, retrieve, generate)\n' "$answer_time"
cat <<EOF

Next: open $BASE and create your own admin account. The setup code is in
  $COMPOSE logs web
The throwaway account $email stays, with a password nobody knows, and its API
key is revoked now. The sample document stays in the index.
EOF
