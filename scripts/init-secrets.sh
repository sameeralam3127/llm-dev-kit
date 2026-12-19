#!/usr/bin/env bash
# Generate local Docker secret files for `compose.lite.yml` under ./secrets/
# (mode 0700 directory, mode 0600 files). Idempotent: existing files are kept.
set -euo pipefail

SECRETS_DIR="${SECRETS_DIR:-secrets}"
umask 077
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

rand_hex() {
  openssl rand -hex 32
}

rand_b64() {
  openssl rand -base64 32
}

write_if_missing() {
  local name=$1 value=$2
  local path="$SECRETS_DIR/$name"
  if [[ ! -f "$path" ]]; then
    printf '%s' "$value" > "$path"
  fi
  # Host dir ./secrets stays 0700; individual bind-mounted files need 0644 so
  # non-root container UIDs (postgres 999, appuser 1000, nextjs 1001) can read
  # their own /run/secrets/* mounts on Linux.
  chmod 644 "$path"
}

write_if_missing postgres_password "$(rand_hex)"
write_if_missing core_api_db_password "$(rand_hex)"
write_if_missing ingest_worker_db_password "$(rand_hex)"
write_if_missing model_gateway_db_password "$(rand_hex)"
write_if_missing web_db_password "$(rand_hex)"

pg_pw=$(cat "$SECRETS_DIR/postgres_password")
core_db_pw=$(cat "$SECRETS_DIR/core_api_db_password")
worker_db_pw=$(cat "$SECRETS_DIR/ingest_worker_db_password")
gw_db_pw=$(cat "$SECRETS_DIR/model_gateway_db_password")
web_db_pw=$(cat "$SECRETS_DIR/web_db_password")

write_if_missing migration_database_url "postgresql://postgres:${pg_pw}@postgres:5432/llm_dev_kit"
write_if_missing core_api_database_url "postgresql://ldk_core_api:${core_db_pw}@postgres:5432/llm_dev_kit"
write_if_missing ingest_worker_database_url "postgresql://ldk_ingest_worker:${worker_db_pw}@postgres:5432/llm_dev_kit"
write_if_missing model_gateway_database_url "postgresql://ldk_model_gateway:${gw_db_pw}@postgres:5432/llm_dev_kit"
write_if_missing web_database_url "postgresql://ldk_web:${web_db_pw}@postgres:5432/llm_dev_kit?schema=app"

write_if_missing redis_password "$(rand_hex)"
redis_pw=$(cat "$SECRETS_DIR/redis_password")
write_if_missing redis_url "redis://:${redis_pw}@redis:6379/0"

write_if_missing auth_secret "$(rand_b64)"
write_if_missing api_key_pepper "$(rand_hex)"
write_if_missing core_api_token "$(rand_hex)"
write_if_missing ingest_worker_token "$(rand_hex)"
write_if_missing web_service_token "$(rand_hex)"

echo "Secrets ready in $SECRETS_DIR/ (existing files preserved)."
