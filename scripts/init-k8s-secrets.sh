#!/usr/bin/env bash
# Create or update the Kubernetes Secret required by the llm-dev-kit Helm chart.
# Secrets are never written into values.yaml or container env vars; pods mount
# only the keys they need as read-only files under /run/secrets/.
#
# Usage:
#   scripts/init-k8s-secrets.sh [release-name] [namespace]
#
# Environment overrides:
#   SECRET_NAME       Secret name (default: <release>-llm-dev-kit-secrets)
#   POSTGRES_HOST     Postgres Service/host (default: <fullname>-postgres)
#   POSTGRES_PORT     Postgres port (default: 5432)
#   POSTGRES_DB       Database name (default: llm_dev_kit)
#   POSTGRES_USER     Migration/admin user (default: postgres)
#   REDIS_HOST        Redis Service/host (default: <fullname>-redis)
#   REDIS_PORT        Redis port (default: 6379)
#   INCLUDE_REDIS     1 (default) or 0
#   SECRETS_DIR       Optional dir with pre-generated files from scripts/init-secrets.sh
set -euo pipefail

RELEASE="${1:-llm-dev-kit}"
NAMESPACE="${2:-llm-dev-kit}"

if [[ "$RELEASE" == *llm-dev-kit* ]]; then
  FULLNAME="$RELEASE"
else
  FULLNAME="${RELEASE}-llm-dev-kit"
fi
FULLNAME="${FULLNAME:0:63}"
FULLNAME="${FULLNAME%-}"

SECRET_NAME="${SECRET_NAME:-${FULLNAME}-secrets}"
POSTGRES_HOST="${POSTGRES_HOST:-${FULLNAME}-postgres}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
POSTGRES_DB="${POSTGRES_DB:-llm_dev_kit}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
REDIS_HOST="${REDIS_HOST:-${FULLNAME}-redis}"
REDIS_PORT="${REDIS_PORT:-6379}"
INCLUDE_REDIS="${INCLUDE_REDIS:-1}"

if kubectl -n "$NAMESPACE" get secret "$SECRET_NAME" >/dev/null 2>&1; then
  echo "Secret '$SECRET_NAME' already exists in namespace '$NAMESPACE' (leaving unchanged)."
  exit 0
fi

rand_hex() { openssl rand -hex 32; }
rand_b64() { openssl rand -base64 32; }

PG_PW="$(rand_hex)"
CORE_DB_PW="$(rand_hex)"
WORKER_DB_PW="$(rand_hex)"
GW_DB_PW="$(rand_hex)"
WEB_DB_PW="$(rand_hex)"
REDIS_PW="$(rand_hex)"

ARGS=(
  --from-literal="POSTGRES_PASSWORD=${PG_PW}"
  --from-literal="CORE_API_DB_PASSWORD=${CORE_DB_PW}"
  --from-literal="INGEST_WORKER_DB_PASSWORD=${WORKER_DB_PW}"
  --from-literal="MODEL_GATEWAY_DB_PASSWORD=${GW_DB_PW}"
  --from-literal="WEB_DB_PASSWORD=${WEB_DB_PW}"
  --from-literal="MIGRATION_DATABASE_URL=postgresql://${POSTGRES_USER}:${PG_PW}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}"
  --from-literal="CORE_API_DATABASE_URL=postgresql://ldk_core_api:${CORE_DB_PW}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}"
  --from-literal="INGEST_WORKER_DATABASE_URL=postgresql://ldk_ingest_worker:${WORKER_DB_PW}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}"
  --from-literal="MODEL_GATEWAY_DATABASE_URL=postgresql://ldk_model_gateway:${GW_DB_PW}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}"
  --from-literal="WEB_DATABASE_URL=postgresql://ldk_web:${WEB_DB_PW}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}?schema=app"
  --from-literal="AUTH_SECRET=$(rand_b64)"
  --from-literal="API_KEY_PEPPER=$(rand_hex)"
  --from-literal="CORE_API_TOKEN=$(rand_hex)"
  --from-literal="INGEST_WORKER_TOKEN=$(rand_hex)"
  --from-literal="WEB_SERVICE_TOKEN=$(rand_hex)"
)

if [[ "$INCLUDE_REDIS" == "1" ]]; then
  ARGS+=(
    --from-literal="REDIS_PASSWORD=${REDIS_PW}"
    --from-literal="REDIS_URL=redis://:${REDIS_PW}@${REDIS_HOST}:${REDIS_PORT}/0"
  )
fi

kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
kubectl -n "$NAMESPACE" create secret generic "$SECRET_NAME" "${ARGS[@]}"
echo "Created Secret '$SECRET_NAME' in namespace '$NAMESPACE'."
