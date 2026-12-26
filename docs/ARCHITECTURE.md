# Architecture

LLM Dev Kit ships two runnable Docker Compose stacks in this repository:

| Layer | v3 stack ([`compose.lite.yml`](../compose.lite.yml)) | v1 default stack ([`docker-compose.yml`](../docker-compose.yml)) |
| --- | --- | --- |
| Entry point | `edge` (non-root Nginx on `:8080`, only published port) | `nginx` on `:8080` |
| Web app & identity | `web` (Next.js 16, Auth.js, Prisma on Postgres `app` schema) | `web` (Next.js 16, Auth.js, SQLite) |
| Chat, auth & retrieval | `core-api` (Postgres + pgvector hybrid search, `/v1`, `/api/v1`) | `rag-service` + Redis + Chroma |
| Background ingestion | `ingest-worker` (`FOR UPDATE SKIP LOCKED` Postgres job queue) | Synchronous HTTP in `rag-service` |
| Model access | `model-gateway` (sole model caller, `SOVEREIGN_MODE=true`, DB audit) | `llm-service` |
| System of record | Postgres 16 + pgvector (`app` + `core` schemas, least-privilege roles) | SQLite + ChromaDB + Redis |
| Network isolation | `lite-internal` (`internal: true`) for all backend services including `model-gateway`; `lite-egress` only with opt-in `compose.cloud.yml` | Compose default bridge network |

v1 remains the default for `docker compose up` until `2.0.0`; `compose.lite.yml` runs the v3 stack alongside it with its own Postgres volume and Docker secrets. For production-shaped deployments, `deploy/compose.yml` provides the image-based equivalent (GHCR v3 image publishing lands with `2.0.0`), paired with the opt-in `deploy/compose.cloud.yml` overlay mirroring `compose.cloud.yml`.

---

## v3 target architecture (`compose.lite.yml`)

```mermaid
flowchart LR
  B[Browser] --> E[edge :8080<br/>non-root Nginx]
  SDK[Scripts & SDKs] -->|Workspace API key| E
  E -->|/, /api/*| W[web<br/>Next.js + Auth.js]
  E -->|/v1/*, /api/v1/*| C[core-api<br/>auth, workspaces, hybrid search]
  W -->|signed user JWT + service token| C
  C -->|enqueue jobs & query chunks| PG[(Postgres 16 + pgvector)]
  W -->|users, chats, keys in app schema| PG
  I[ingest-worker<br/>SKIP LOCKED queue] -->|claim & index| PG
  C -->|chat & query embeddings| G[model-gateway<br/>sole model caller]
  I -->|chunk embeddings| G
  G -->|audit every call| PG
  G --> O[Ollama]
  G -. opt-in compose.cloud.yml .-> CL[Cloud providers]

  subgraph internal [lite-internal: internal: true, no outbound route]
    W
    C
    I
    G
    PG
    O
  end
```

### Routing (`edge` / [`nginx/nginx.lite.conf`](../nginx/nginx.lite.conf))

| Public path | Upstream | Notes |
| --- | --- | --- |
| `/v1/*` | `core-api:8030` | OpenAI-compatible chat & models over SSE; requires user JWT or workspace API key |
| `/api/v1/*` | `core-api:8030` | Workspaces, workspace API keys, document upload/listing/removal |
| `/api/*` | `web:3000` | Web-owned APIs; returns real upstream `502`/`503`/`504` on failure |
| `/` | `web:3000` | Chat UI & `/admin`; serves `/_starting.html` while `web` boots |

SSE responses disable proxy buffering (`proxy_buffering off`), and every proxied location preserves `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` so per-address rate limits cannot be spoofed.

### Service responsibilities

- **`edge`** — Runs unprivileged (`uid=101`) on port `8080` with `read_only: true`, dropped Linux capabilities (`cap_drop: [ALL]`), and `no-new-privileges:true`. It is the only service publishing a host port (`127.0.0.1:8080` by default).
- **`web`** — Next.js standalone app built with `DATABASE_PROVIDER=postgresql`. Owns identity (`User`, `Account`, `Session`, `SigningKey`, `SsoProvider`) and chat history (`Folder`, `Chat`, `Message`, `MessageVersion`, `MessageFeedback`) in the Postgres `app` schema. Acts on a user's behalf against `core-api` using short-lived RS256 JWTs and syncs team workspace roles via `WEB_SERVICE_TOKEN`.
- **`core-migrate`** — One-shot bootstrap (`python -m core_api.bootstrap`) run before app containers start. Applies Alembic migrations (`0001`–`0012`, through `0012_rate_limits.py`) to schema `core`, sets passwords on the three runtime roles (`ldk_core_api`, `ldk_ingest_worker`, `ldk_model_gateway`), and provisions `ldk_web` owning schema `app` with zero privileges on `core`.
- **`core-api`** — Validates user sessions (`auth.local` JWKS) and workspace API keys (`HMAC-SHA-256` with `API_KEY_PEPPER`), enforces per-workspace RBAC (`owner` / `editor` / `reader`), enqueues document ingestion jobs, runs hybrid retrieval (pgvector HNSW cosine + Postgres `tsvector` fused with Reciprocal Rank Fusion, always filtered by `workspace_id` in SQL), and streams cited answers over SSE.
- **`ingest-worker`** — Polls `core.ingestion_jobs` with `SELECT ... FOR UPDATE SKIP LOCKED`, parses PDFs behind the `Parser` port, chunks text, requests embeddings from `model-gateway`, and atomically replaces a document's chunks inside one transaction.
- **`model-gateway`** — The only service permitted to load `LLM` and `EMBEDDER` plugins. Authenticates internal callers (`CORE_API_TOKEN`, `INGEST_WORKER_TOKEN`), enforces `SOVEREIGN_MODE=true` before any call (refusing cloud providers and Ollama `-cloud` models without importing `litellm`), and writes an append-only row to `core.audit_events` for every model call.

---

## Ingestion and retrieval data flow

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant Edge as edge
  participant Web as web
  participant Core as core-api
  participant PG as Postgres (core)
  participant Worker as ingest-worker
  participant GW as model-gateway

  Admin->>Edge: Upload PDF (/api/admin/documents)
  Edge->>Web: Forward request
  Web->>Core: POST /api/v1/documents (user JWT)
  Core->>PG: Insert document, blob & queued job (1 tx)
  Core-->>Web: 202 Accepted (document id)

  loop Poll with SKIP LOCKED
    Worker->>PG: Claim due ingestion_job
    Worker->>Worker: Extract PDF text & chunk
    Worker->>GW: POST /embed (INGEST_WORKER_TOKEN)
    GW->>PG: Insert audit_event
    GW-->>Worker: 768-dim vectors
    Worker->>PG: Replace chunks & mark ready (1 tx)
  end

  Admin->>Edge: Ask question (/api/chat)
  Edge->>Web: Forward request
  Web->>Core: POST /v1/chat/completions (user JWT)
  Core->>GW: Embed question
  Core->>PG: Hybrid search (pgvector + FTS, WHERE workspace_id = ?)
  Core->>GW: Stream chat completion
  GW-->>Core: SSE deltas
  Core-->>Web: SSE answer + citations
```

---

## Database isolation and least-privilege roles

One Postgres 16 + pgvector database holds two isolated schemas:

- **`app`** — Owned by `ldk_web` (managed by Prisma). `ldk_web` has all privileges on `core` revoked.
- **`core`** — Owned by the migration role (`MIGRATION_DATABASE_URL`, managed by Alembic). Runtime services connect as dedicated `NOLOGIN`-turned-`LOGIN` roles created by migration `0009`:
  - `ldk_core_api`: read/write on workspaces, memberships, keys, uploads, provenance; **`INSERT` only** on `core.audit_events`.
  - `ldk_ingest_worker`: `SELECT`/`UPDATE` on jobs and documents, `SELECT` on blobs, `SELECT`/`INSERT`/`DELETE` on chunks.
  - `ldk_model_gateway`: **`INSERT` only** on `core.audit_events`.

`core-api`, `ingest-worker`, and `model-gateway` run `refuse_owner_role` on startup and refuse to boot if given a superuser or schema-owner connection string, ensuring a compromised service cannot disable or drop the append-only audit triggers.

---

## Operational and security boundaries

- **Docker secrets, not environment variables:** Passwords, database URLs, `AUTH_SECRET`, `API_KEY_PEPPER`, `WEB_SERVICE_TOKEN`, `CORE_API_TOKEN`, and `INGEST_WORKER_TOKEN` are mounted under `/run/secrets/` via Compose `secrets:` (`scripts/init-secrets.sh` generates local files under `./secrets/`).
- **Read-only root filesystems & dropped capabilities:** Every service in `compose.lite.yml` sets `read_only: true`, a non-root `user`, `cap_drop: [ALL]`, and `no-new-privileges:true`, using bounded `tmpfs` mounts only where runtime temp files are required.
- **Egress isolation (`SOVEREIGN_MODE=true`):** `web`, `core-api`, `ingest-worker`, `postgres`, `redis`, `ollama`, and `model-gateway` sit solely on `lite-internal` (`internal: true`) by default in `compose.lite.yml` and `deploy/compose.yml`. `lite-egress` is attached to `model-gateway` only when layering the opt-in `compose.cloud.yml` (or `deploy/compose.cloud.yml`) overlay, and in sovereign mode `model-gateway` neither loads cloud plugins nor permits `-cloud` models.
- **Telemetry kill list:** `DO_NOT_TRACK`, Next.js telemetry, `HF_HUB_DISABLE_TELEMETRY`, `ANONYMIZED_TELEMETRY`, `OTEL_SDK_DISABLED`, and `LITELLM_LOCAL_MODEL_COST_MAP` are disabled by default in every image.

See [PRIVACY.md](PRIVACY.md) for the privacy model, telemetry kill list, data inventory, and verification commands, and the Architecture Decision Records in [`docs/adr/`](adr/):
- [ADR 0001 — Postgres 16 + pgvector over Qdrant, Chroma, and Kafka](adr/0001-postgres-over-qdrant-chroma-kafka.md)
- [ADR 0002 — Authentication at the edge, web identity issuer, and core-api](adr/0002-auth-at-edge-and-core-api.md)
- [ADR 0003 — Egress isolation and sovereign mode by construction](adr/0003-egress-isolation.md)

---

## Distribution and published images

All 10 container images are built for **`linux/amd64` and `linux/arm64`** via
Docker Buildx and gated by `.github/workflows/ci.yml` before
`.github/workflows/publish.yml` pushes anything:

| Stack | Published images (`<registry>/llm-dev-kit-<service>`) |
| --- | --- |
| v1 default / standalone | `gateway` (with `nginx.conf` baked in), `web`, `llm-service`, `rag-service`, `mcp-service` |
| v3 lite (`deploy/compose.yml`) | `edge`, `web-pg` (`DATABASE_PROVIDER=postgresql`), `core-api`, `model-gateway`, `ingest-worker` |

- **Pipeline order:** `lint` → `typecheck` → `test` → `build` → `size budget` → `Trivy` (fails on `HIGH`/`CRITICAL`) → `Syft SPDX SBOM` → stack smoke/e2e → multi-arch Buildx (`amd64` + `arm64`) → `cosign sign` → GitHub build-provenance attestation → push.
- **Registry transition:** Docker Hub (`docker.io/sameeralam3127/llm-dev-kit-<service>`) is primary (enabled when `DOCKERHUB_TOKEN` is set in repository secrets). GHCR (`ghcr.io/sameeralam3127/llm-dev-kit-<service>`) remains published for one release with a deprecation warning.
- **Compose entry points:**
  - [`deploy/compose.standalone.yml`](../deploy/compose.standalone.yml) — single-file download with zero bind mounts or build contexts; needs only `AUTH_SECRET`.
  - [`deploy/compose.yml`](../deploy/compose.yml) — hardened v3 stack using published images, `internal: true` networking, and Docker secrets.
  - [`docker-compose.yml`](../docker-compose.yml) / [`compose.lite.yml`](../compose.lite.yml) — build-from-source stacks for local development and CI.
