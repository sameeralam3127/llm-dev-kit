#!/usr/bin/env bash
# Tear down a Compose stack and remove its containers, networks, and named volumes.
#
#   scripts/wipe.sh                        # interactive confirmation (type WIPE)
#   scripts/wipe.sh --yes                  # non-interactive (for CI/scripts)
#   WIPE_CONFIRM=1 scripts/wipe.sh         # non-interactive via environment
#   scripts/wipe.sh --include-secrets      # also delete ./secrets/ and .env
#
# Never deletes ./secrets/ or .env unless --include-secrets is passed.
# Backups under backups/ are never touched.
#
# COMPOSE sets the compose command, for a stack that is not the default one:
#   COMPOSE="docker compose -p llm-dev-kit-lite -f compose.lite.yml" scripts/wipe.sh
# SECRETS_DIR overrides ./secrets (default: secrets).
# ENV_FILE overrides .env (default: .env).
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose}"
SECRETS_DIR="${SECRETS_DIR:-secrets}"
ENV_FILE="${ENV_FILE:-.env}"
CONFIRM="${WIPE_CONFIRM:-0}"
INCLUDE_SECRETS=0

die() { printf 'wipe: %s\n' "$1" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: scripts/wipe.sh [--yes] [--include-secrets] [--help]

Stops the Compose stack and removes its containers, networks, and named volumes.

Options:
  -y, --yes           Skip interactive WIPE confirmation (or set WIPE_CONFIRM=1)
  --include-secrets   Also delete ./secrets/ and .env (preserved by default)
  -h, --help          Show this help message

Environment:
  COMPOSE             Compose command (default: docker compose)
  WIPE_CONFIRM        Set to 1 to skip interactive confirmation
  SECRETS_DIR         Secrets directory path (default: secrets)
  ENV_FILE            Env file path (default: .env)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y|--yes)
      CONFIRM=1
      shift
      ;;
    --include-secrets)
      INCLUDE_SECRETS=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1 (try --help)"
      ;;
  esac
done

read -r -a compose_cmd <<< "$COMPOSE"
project=$("${compose_cmd[@]}" config 2>/dev/null | sed -n 's/^name: //p' | head -n 1)
[[ -n $project ]] || die "could not read the compose project (does \$COMPOSE config work?)"

volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)

echo "Wipe plan for Compose project: $project"
echo "  Will delete:"
echo "    - containers and networks for project $project"
if [[ -n $volumes ]]; then
  while IFS= read -r vol; do
    [[ -n $vol ]] && echo "    - volume: $vol"
  done <<< "$volumes"
else
  echo "    - named volumes: (none currently present)"
fi
if [[ $INCLUDE_SECRETS == 1 ]]; then
  [[ -e $SECRETS_DIR ]] && echo "    - secrets directory: $SECRETS_DIR/"
  [[ -e $ENV_FILE ]] && echo "    - env file: $ENV_FILE"
fi

echo "  Will preserve:"
if [[ $INCLUDE_SECRETS == 0 ]]; then
  [[ -e $SECRETS_DIR ]] && echo "    - secrets directory: $SECRETS_DIR/"
  [[ -e $ENV_FILE ]] && echo "    - env file: $ENV_FILE"
fi
echo "    - backups/ (if present)"

if [[ $CONFIRM != 1 ]]; then
  if [[ ! -t 0 ]]; then
    die "refusing to wipe without confirmation on a non-interactive terminal (pass --yes or set WIPE_CONFIRM=1)"
  fi
  printf '\nType WIPE to permanently delete the data listed above: '
  IFS= read -r answer || answer=""
  if [[ $answer != "WIPE" ]]; then
    echo "Aborted. Nothing was deleted."
    exit 1
  fi
fi

echo "Removing stack $project..."
"${compose_cmd[@]}" down --volumes --remove-orphans

# Also remove any project-labeled volumes from profiles not enabled in $COMPOSE.
remaining_volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)
if [[ -n $remaining_volumes ]]; then
  while IFS= read -r vol; do
    [[ -n $vol ]] && docker volume rm "$vol" >/dev/null
  done <<< "$remaining_volumes"
fi

deleted_secrets=0
deleted_env=0
if [[ $INCLUDE_SECRETS == 1 ]]; then
  if [[ -e $SECRETS_DIR ]]; then
    rm -rf -- "$SECRETS_DIR"
    deleted_secrets=1
  fi
  if [[ -e $ENV_FILE ]]; then
    rm -f -- "$ENV_FILE"
    deleted_env=1
  fi
fi

echo ""
echo "Wipe complete for project $project."
echo "  Deleted:"
echo "    - containers and networks"
if [[ -n $volumes ]]; then
  while IFS= read -r vol; do
    [[ -n $vol ]] && echo "    - volume: $vol"
  done <<< "$volumes"
fi
[[ $deleted_secrets == 1 ]] && echo "    - secrets directory: $SECRETS_DIR/"
[[ $deleted_env == 1 ]] && echo "    - env file: $ENV_FILE"

echo "  Preserved:"
if [[ $INCLUDE_SECRETS == 0 ]]; then
  if [[ -e $SECRETS_DIR ]]; then
    echo "    - secrets directory: $SECRETS_DIR/"
  else
    echo "    - secrets directory: $SECRETS_DIR/ (not present)"
  fi
  if [[ -e $ENV_FILE ]]; then
    echo "    - env file: $ENV_FILE"
  else
    echo "    - env file: $ENV_FILE (not present)"
  fi
fi
echo "    - backups/ (if present)"
