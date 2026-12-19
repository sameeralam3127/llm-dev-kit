# Privacy and Sovereignty

LLM Dev Kit runs **sovereign by default** (`SOVEREIGN_MODE=true`): prompts,
uploaded documents, embeddings, and telemetry stay on your machine unless an
operator explicitly turns sovereign mode off or configures an external service.

This document explains what stays local, what can leave the machine when opted
in, what is stored, and how to verify the guarantees yourself. For the full
service topology, see [ARCHITECTURE.md](ARCHITECTURE.md) and
[ADR 0003 — Egress isolation and sovereign mode by construction](adr/0003-egress-isolation.md).

---

## What stays local vs. what can leave the machine

| Capability | v1 default (`docker-compose.yml`) | v3 stack (`compose.lite.yml` / `deploy/compose.yml`) |
| --- | --- | --- |
| **Default (`SOVEREIGN_MODE=true`)** | `llm-service` refuses cloud providers and Ollama cloud models; traffic stays on your machine and configured `OLLAMA_HOST` | `model-gateway` is the sole model caller, refuses cloud providers and Ollama cloud models, and does not import `litellm`. Every backend container, including `model-gateway`, sits on `lite-internal` (`internal: true`) with no outbound route |
| **Network boundary** | Services share the default bridge network `llm-dev-kit-network`; `llm-service` reaches host Ollama via `host.docker.internal` | `edge` binds `127.0.0.1:8080` only. `web`, `core-api`, `ingest-worker`, `postgres`, `core-migrate`, `ollama`, `redis`, and `model-gateway` attach only to `lite-internal` (`internal: true`) by default. `lite-egress` is attached solely to `model-gateway` when layering the opt-in `compose.cloud.yml` (or `deploy/compose.cloud.yml`) overlay |
| **Opted-in cloud mode (`SOVEREIGN_MODE=false`)** | Setting provider keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`) or `ALLOW_REQUEST_API_KEYS=true` routes those chat calls to the provider through LiteLLM | Layering `compose.cloud.yml` (or `deploy/compose.cloud.yml`) attaches `lite-egress` to `model-gateway` for outbound provider calls; only `model-gateway` loads cloud plugins for configured keys, and every external call is recorded in `core.audit_events` with `egress = true` |
| **External sign-in (optional)** | Setting `AUTH_GOOGLE_*`, `AUTH_KEYCLOAK_*`, `AUTH_OIDC_*`, or adding a provider in **Admin → Sign-in providers** sends sign-in traffic to the identity provider you configure | Same when configured in `web` |
| **Observability (optional)** | `OTEL_SDK_DISABLED=true` by default; the `observability` profile uses an `internal: true` network | `OTEL_SDK_DISABLED=true` by default. Even when enabled, `SOVEREIGN_MODE=true` restricts OTLP destinations to literal loopback and the private `otel-collector` service alias (see [docs/v3/OBSERVABILITY.md](v3/OBSERVABILITY.md)) |
| **Prompt logging** | `DEBUG_LOG_PROMPTS=false` by default; prompts are not written to logs unless explicitly enabled | Same |

> **Note on macOS GPUs:** In `compose.lite.yml`, `ollama` runs inside
> `lite-internal` (CPU-only on macOS). Pointing `OLLAMA_HOST` at host Ollama via
> `host.docker.internal` restores GPU acceleration but trades network-level
> isolation for code-level enforcement only.
>
> **Production-shaped deployments:** `deploy/compose.yml` provides the
> image-based equivalent of `compose.lite.yml` with the same `lite-internal`
> default, paired with the opt-in `deploy/compose.cloud.yml` egress overlay for
> `model-gateway`. GHCR publishing for the v3 service images lands with
> `2.0.0`.

---

## Ollama `-cloud` and `:cloud` models

Ollama lists certain remote models (such as `gpt-oss:120b-cloud`,
`glm-4.6:cloud`, and `kimi-k2-cloud`) alongside local models. Calling one
forwards your prompt to `ollama.com` even when no OpenAI, Gemini, or Anthropic
key is configured.

The shared rule in `ldk_core.egress.is_ollama_cloud` treats any model id with:

- a `:cloud` tag,
- a tag ending in `-cloud`, or
- a base name ending in `-cloud`

as external egress. When `SOVEREIGN_MODE=true`:

1. `model-gateway` hides those models from model listings.
2. `model-gateway` rejects requests for them (and any `openai/*`, `gemini/*`,
   or `anthropic/*` model id) with HTTP `403` before any call is made.
3. The refusal is recorded in `core.audit_events` with `action = 'model.denied'`
   and `egress = false`.

---

## Telemetry kill list

Telemetry is disabled inside the **Docker images themselves**, not just in
Compose files, so standalone container runs stay silent too:

| Component | Environment / code setting | Where enforced |
| --- | --- | --- |
| Python base image (all Python services) | `DO_NOT_TRACK=1`, `ANONYMIZED_TELEMETRY=False`, `HF_HUB_DISABLE_TELEMETRY=1`, `OTEL_SDK_DISABLED=true`, `LITELLM_TELEMETRY_DISABLED=True` | `Dockerfile` (`base` stage) |
| LiteLLM (`llm-service`, `model-gateway`) | `LITELLM_LOCAL_MODEL_COST_MAP=True` (bundled cost map, no import-time download), `litellm.telemetry = False`, `litellm.suppress_debug_info = True`, LiteLLM loggers disabled | `Dockerfile`, `services/plugins/litellm/src/ldk_plugin_litellm/provider.py`, `services/model_gateway/src/model_gateway/main.py` |
| ChromaDB (`chroma`, v1) | `ANONYMIZED_TELEMETRY: "FALSE"` (plus client code) | `docker-compose.yml`, `Dockerfile` |
| Next.js (`web`) | `NEXT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1` | `web/Dockerfile` (`build` and `runtime` stages) |
| Prisma CLI (`web`) | `CHECKPOINT_DISABLE=1` (disables update checks) | `web/Dockerfile` (`runtime` stage) |
| Grafana (`observability` profile) | `GF_ANALYTICS_REPORTING_ENABLED="false"`, `GF_ANALYTICS_CHECK_FOR_UPDATES="false"`, `GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES="false"`, `GF_SECURITY_DISABLE_GRAVATAR="true"`, `GF_PLUGINS_PREINSTALL_DISABLED="true"`, `GF_SECURITY_DATA_SOURCE_PROXY_WHITELIST="prometheus:9090 tempo:3200 loki:3100"` | `docker-compose.yml` |

In addition, when `SOVEREIGN_MODE=true`, `model-gateway` never loads the
`ldk_plugin_litellm` entry point, so `litellm` is not even imported.

---

## Data inventory

| Store | Stack | What is stored |
| --- | --- | --- |
| **Postgres `app` schema** / **SQLite `web_data` (`/data/web.db`)** | v3 / v1 | Users and roles, linked OAuth/SSO accounts, sessions, verification tokens, SSO provider settings (client secrets encrypted with AES-256-GCM using a key derived from `AUTH_SECRET`), personal API key SHA-256 hashes, encrypted token-signing keys, folders, chats, messages, message versions, feedback, and share links |
| **Postgres `core` schema** | v3 | `workspaces`, `memberships`, workspace `api_keys` (HMAC-SHA-256 hashed with `API_KEY_PEPPER`), `documents`, `chunks` (text, pgvector embeddings, `tsvector`), `ingestion_jobs`, `conversations` and `messages` (answer provenance: retrieved chunk IDs, model, token counts), and `rate_limits` |
| **`core.document_blobs`** | v3 | Original uploaded PDF bytes (`bytea` TOAST) stored in the same transaction as the document row so uploads can be re-indexed; deleted automatically with the document (`ON DELETE CASCADE`) |
| **`core.audit_events`** | v3 | Append-only audit trail (`actor`, `workspace_id`, `action`, `resource`, `model`, `egress`, `request_id`, `detail`). Protected by database triggers that reject `UPDATE`, `DELETE`, and `TRUNCATE`; has no foreign key to `workspaces` so history survives workspace deletion |
| **ChromaDB (`chroma_data` at `/data`)** | v1 | Extracted text chunks and vector embeddings. Original PDF bytes are **not** stored in v1 |
| **Redis** | v1 / v3 | Ephemeral cache and rate-limit state with no persistent volume. In `compose.lite.yml`, persistence is disabled (`--save "" --appendonly no`) |
| **Ollama (`ollama_data` / `lite_ollama_data`)** | v1 / v3 | Downloaded local model weights |
| **Container logs** | v1 / v3 | Docker `json-file` logs rotated by `LOG_MAX_SIZE` (`10m`) and `LOG_MAX_FILE` (`3`) in `docker-compose.yml`. Prompts are omitted while `DEBUG_LOG_PROMPTS=false` |

---

## Retention and deletion

- **`RETENTION_CHAT_DAYS`** (default: unset, keep forever) — Deletes chats and
  their messages after the configured number of days without activity.
- **`SHARE_LINK_TTL_DAYS`** (default: unset, keep forever) — Stops serving
  published share links after the configured number of days.
- **`API_KEY_MAX_AGE_DAYS`** (default: unset, keep forever) — Rejects personal
  API keys older than the configured number of days; the keys list shows the
  expiry date.
- **Document deletion** — Removing a document deletes its chunks and, in v3,
  cascades to its stored PDF bytes in `core.document_blobs`.
- **Wiping local data** — Use `make wipe` to remove persisted stack data and
  volumes when decommissioning or resetting an environment. Remember that
  deleting an account or document does **not** remove it from older backups, so
  keep backup retention short.

---

## Secrets and backups

- **v1 (`docker-compose.yml`):** Secrets live in `.env`, notably `AUTH_SECRET`
  (session signing and encryption of token-signing keys and saved SSO provider
  secrets; use `AUTH_SECRET_PREVIOUS` while rotating). Never commit `.env` or
  store it alongside backups.
- **v3 (`compose.lite.yml`):** Database URLs, passwords, `AUTH_SECRET`,
  `API_KEY_PEPPER`, `WEB_SERVICE_TOKEN`, `CORE_API_TOKEN`, and
  `INGEST_WORKER_TOKEN` are generated locally under `./secrets/` by
  `scripts/init-secrets.sh` (`make lite-secrets`) and mounted under
  `/run/secrets/`. None of these values appear in container `Config.Env`.
- **Backups:** See [docs/backup.md](backup.md) for backup, restore, and
  verification procedures. Encrypt archives before they leave the machine (for
  example with `age` or `gpg`), keep archive permissions at `600`, store copies
  separately from `.env` / `./secrets/`, and rotate old archives.

---

## Verify sovereignty yourself

Run the static and runtime checks included in the repository:

1. **Architectural import boundaries** (only `model-gateway` may load `LLM` and
   `EMBEDDER` plugins; services cannot bypass the registry):

   ```bash
   pytest tests/test_architecture.py
   ```

2. **Image telemetry kill list** (verifies the environment variables baked into
   `Dockerfile` and `web/Dockerfile`):

   ```bash
   pytest tests/test_telemetry_off.py
   ```

3. **Runtime `lite` stack smoke test** (confirms `Internal=true` on attached
   networks, verifies external DNS and TCP both fail inside `core-api`,
   `ingest-worker`, and `model-gateway`—unless `SMOKE_ALLOW_EGRESS=1` is set to
   skip `model-gateway` for the opt-in cloud overlay—checks `model-gateway`
   `/health` reports `"sovereign_mode":true`, confirms live HTTP `403` refusal
   of `openai/gpt-4o` and `llama3.1-cloud`, and checks container `Config.Env`
   across `edge`, `web`, `core-migrate`, `core-api`, `model-gateway`,
   `ingest-worker`, and `postgres` for leaked secrets):

   ```bash
   make lite-smoke
   # or directly:
   scripts/smoke-lite.sh
   ```

4. **End-to-end `lite` journey** (registers an admin, uploads a PDF, waits for
   `ingest-worker`, gets a cited SSE answer, confirms `403` refusal for
   `openai/gpt-4o` and `llama3.1-cloud`, and checks `core.audit_events` for zero
   `egress = true` rows):

   ```bash
   python tests/e2e/run-lite-journey.py
   ```

5. **Inspect the audit log directly** (on a running `lite` stack, zero rows
   should be returned while operating in sovereign mode):

   ```bash
   docker compose -p llm-dev-kit-lite -f compose.lite.yml exec postgres \
     psql -U postgres -d llm_dev_kit \
     -c "SELECT occurred_at, actor, action, model, egress FROM core.audit_events WHERE egress = true;"
   ```

6. **Encrypted backup, wipe, restore, and RAG verification** (runs an encrypted
   backup → wipe → restore → sign-in → RAG query cycle; also exercised in CI's
   `lite-stack` job—see [docs/backup.md](backup.md)):

   ```bash
   make lite-restore-check
   # or directly:
   scripts/restore-lite-check.sh
   ```
