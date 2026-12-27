# Kubernetes (Helm)

Deploy LLM Dev Kit on Kubernetes using the Helm chart at
[`deploy/helm/llm-dev-kit`](../../deploy/helm/llm-dev-kit).

> **Stack note:** This chart deploys the current **v3 hardened architecture**
> (`web-pg`, `core-api`, `ingest-worker`, `model-gateway`, `core-migrate`,
> Postgres 16 + pgvector, Redis, optional Ollama, and optional `edge` Nginx
> proxy) — matching [`deploy/compose.yml`](../../deploy/compose.yml) and
> [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md). It supersedes the earlier v1
> design (`rag-service`, `llm-service`, Chroma, SQLite PVC, Keycloak).

## Architecture at a glance

| Component | Kind | Port | Health probe | Notes |
| --- | --- | --- | --- | --- |
| `web` | Deployment + Service | `3000` | `GET /api/health` | Next.js standalone (`llm-dev-kit-web-pg`), Postgres `app` schema |
| `core-api` | Deployment + Service + HPA | `8030` | `GET /health` | Auth, workspaces, hybrid pgvector+FTS search, SSE chat |
| `ingest-worker` | Deployment + HPA | — | `/tmp/ingest-worker-alive` freshness | `FOR UPDATE SKIP LOCKED` ingestion queue worker |
| `model-gateway` | Deployment + Service | `8010` | `GET /health` | Sole model caller, `SOVEREIGN_MODE=true`, DB audit |
| `core-migrate` | Job (`...-migrate-r<rev>`) | — | exits `0` | Alembic migrations + least-privilege runtime roles |
| `postgres` | StatefulSet + Service (optional) | `5432` | `pg_isready` | `pgvector/pgvector:0.8.1-pg16`, PVC |
| `redis` | Deployment + Service (optional) | `6379` | `redis-cli ping` | `redis:7.4.11-alpine`, password from Secret |
| `ollama` | StatefulSet + Service (optional) | `11434` | `ollama list` | External URL by default; opt-in GPU StatefulSet |
| `edge` | Deployment + Service (optional) | `8080` | `GET /login` | Non-root Nginx proxy alternative to Ingress |
| `mcp` | Deployment (optional, stdio) | — | — | Disabled by default; mounts optional `LDK_API_KEY` |

All workloads run non-root (`runAsNonRoot: true`), with `readOnlyRootFilesystem: true`,
`allowPrivilegeEscalation: false`, dropped Linux capabilities (`ALL`), and
`seccompProfile: RuntimeDefault`.

## Prerequisites

- Kubernetes `>= 1.26`
- Helm `>= 3.12`
- An Ingress controller (default: `ingress-nginx`) **or** set `edge.enabled=true`
- `kubectl` configured for your target cluster
- A reachable Ollama endpoint (default external URL) **or** set `ollama.enabled=true`

## 1. Create the Kubernetes Secret

No secret values belong in `values.yaml`. Every backend pod mounts only the
keys it needs as read-only files under `/run/secrets/`.

Use the helper script for a bundled Postgres + Redis install:

```bash
scripts/init-k8s-secrets.sh ldk llm-dev-kit
```

This creates Secret `ldk-llm-dev-kit-secrets` in namespace `llm-dev-kit` with:

- **Bootstrap / migrations:** `MIGRATION_DATABASE_URL`, `CORE_API_DB_PASSWORD`,
  `INGEST_WORKER_DB_PASSWORD`, `MODEL_GATEWAY_DB_PASSWORD`, `WEB_DB_PASSWORD`
- **Per-service DB URLs:** `CORE_API_DATABASE_URL`,
  `INGEST_WORKER_DATABASE_URL`, `MODEL_GATEWAY_DATABASE_URL`, `WEB_DATABASE_URL`
- **Runtime tokens & keys:** `AUTH_SECRET`, `API_KEY_PEPPER`, `CORE_API_TOKEN`,
  `INGEST_WORKER_TOKEN`, `WEB_SERVICE_TOKEN`
- **Bundled state (when enabled):** `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `REDIS_URL`

For production, populate the same keys from External Secrets Operator, Sealed
Secrets, Vault Agent, or your cloud secret manager and point the chart at it via
`--set secrets.existingSecret=<your-secret>`.

## 2. Install

### Default (sovereign mode, bundled Postgres + Redis, external Ollama)

```bash
helm upgrade --install ldk deploy/helm/llm-dev-kit \
  --namespace llm-dev-kit \
  --create-namespace \
  --set config.publicUrl=https://llm.example.com \
  --set 'ingress.hosts[0].host=llm.example.com' \
  --set 'ingress.tls[0].secretName=llm-dev-kit-tls' \
  --set 'ingress.tls[0].hosts[0]=llm.example.com' \
  --set ollama.externalUrl=http://ollama.internal:11434 \
  --set 'ollama.egressCidrs[0]=10.0.0.10/32' \
  --wait
```

Issue the first-admin setup code:

```bash
kubectl -n llm-dev-kit exec -it deploy/ldk-llm-dev-kit-web -- \
  node prisma/issue-admin-setup.mjs admin@example.com
```

### Ingress routing & unbuffered SSE streaming

The default Ingress replaces `nginx/nginx.lite.conf`:

| Path | Upstream |
| --- | --- |
| `/v1` | `core-api:8030` |
| `/api/v1` | `core-api:8030` |
| `/api` | `web:3000` |
| `/` | `web:3000` |

Default `ingress-nginx` annotations disable buffering and raise timeouts so
Server-Sent Events stream cleanly and PDF uploads up to 64 MB succeed:

```yaml
ingress:
  annotations:
    nginx.ingress.kubernetes.io/proxy-buffering: "off"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "300"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "300"
    nginx.ingress.kubernetes.io/proxy-body-size: "64m"
    nginx.ingress.kubernetes.io/proxy-http-version: "1.1"
```

If you don't use an Ingress controller (or want the hardened non-root Nginx
proxy inside the cluster), set `ingress.enabled=false` and `edge.enabled=true`.

## 3. Sovereign mode & NetworkPolicies

By default, `networkPolicy.enabled: true` creates:

1. A **default-deny** ingress and egress `NetworkPolicy` covering every pod in
   the release (allowing only CoreDNS UDP/TCP `53`).
2. Explicit least-privilege allow rules for internal traffic only:
   - Ingress controller (or `edge`) → `web:3000` and `core-api:8030`
   - `web` → `core-api:8030`, Postgres, Redis
   - `core-api` → `web:3000` (JWKS/token), `model-gateway:8010`, Postgres, Redis
   - `ingest-worker` → `model-gateway:8010`, Postgres
   - `core-migrate` → Postgres
   - `model-gateway` → Postgres, and Ollama (bundled pod or `ollama.egressCidrs`)

### Opt-in cloud model egress

To allow cloud providers (OpenAI, Gemini, Anthropic) on `model-gateway` only:

1. Create a separate Secret with `OPENAI_API_KEY`, `GEMINI_API_KEY`, and/or
   `ANTHROPIC_API_KEY`.
2. Pass a values override:

```yaml
sovereignMode: false
secrets:
  cloudExistingSecret: ldk-cloud-keys
networkPolicy:
  allowCloudEgress: true
  # Optional: restrict to specific provider egress CIDRs instead of 0.0.0.0/0
  cloudEgressCidrs: []
```

Cloud API keys are never mounted while `sovereignMode: true`.

## 4. External Postgres, Redis, and in-cluster GPU Ollama

### Managed Postgres + Redis

Set `postgres.enabled: false` and `redis.enabled: false` (plus
`externalRedis.enabled: true` if using managed Redis for cross-replica rate
limiting). Put the managed connection strings in your Kubernetes Secret and
allow NetworkPolicy egress CIDRs:

```yaml
postgres:
  enabled: false
externalPostgres:
  host: pg.internal.example.com
  port: 5432
  egressCidrs:
    - 10.20.0.0/16

redis:
  enabled: false
externalRedis:
  enabled: true
  port: 6379
  egressCidrs:
    - 10.20.1.0/24
```

### In-cluster Ollama with GPU node pool

```yaml
ollama:
  enabled: true
  persistence:
    size: 50Gi
    storageClassName: fast-ssd
  resources:
    requests:
      cpu: "2"
      memory: 8Gi
    limits:
      cpu: "8"
      memory: 24Gi
      nvidia.com/gpu: "1"
  nodeSelector:
    accelerator: nvidia
  tolerations:
    - key: nvidia.com/gpu
      operator: Exists
      effect: NoSchedule
```

## 5. Upgrades

```bash
helm upgrade ldk deploy/helm/llm-dev-kit \
  --namespace llm-dev-kit \
  -f my-values.yaml \
  --set global.imageTag=1.4.0 \
  --wait
```

Each release revision creates a fresh immutable migration Job
(`<fullname>-migrate-r<revision>`) so upgrades never collide with previous
Jobs. Finished Jobs expire automatically after `migrate.ttlSecondsAfterFinished`
(default `600s`).

Because the Helm chart validates `values.yaml` against `values.schema.json`,
invalid types or accidental secret fields under `secrets.*` fail fast before
applying anything to the cluster.

## 6. Scaling

- **`core-api`** — HPA enabled by default (`2–10` replicas at 75% CPU), plus a
  `PodDisruptionBudget` (`minAvailable: 1`).
- **`ingest-worker`** — HPA enabled by default (`1–5` replicas at 75% CPU).
  Workers coordinate via Postgres `FOR UPDATE SKIP LOCKED`, so scaling out is
  safe with zero duplicate processing.
- **`web`** — Backed by Postgres (`app` schema) and optional Redis, so you can
  enable `web.autoscaling.enabled=true` (`2–6` replicas by default) for HA.

Adjust autoscaling bounds in `values.yaml`:

```yaml
coreApi:
  autoscaling:
    enabled: true
    minReplicas: 3
    maxReplicas: 20
    targetCPUUtilizationPercentage: 70
ingestWorker:
  autoscaling:
    enabled: true
    minReplicas: 2
    maxReplicas: 8
web:
  autoscaling:
    enabled: true
    minReplicas: 2
    maxReplicas: 6
```

*(HPAs require `metrics-server` installed in the cluster.)*

## 7. Local testing with `kind`

Run the full end-to-end Helm smoke test (builds local v3 images, loads them
into a temporary `kind` cluster with the stub `fake-ollama` server, installs
the chart, registers an admin, ingests a PDF, verifies cited SSE chat, confirms
sovereign mode refusals and zero secret env vars, and tests `helm upgrade`):

```bash
scripts/smoke-k8s.sh
```

Set `KEEP_CLUSTER=1` to inspect the cluster afterwards.

## 8. Troubleshooting

- **`core-migrate` stuck in `wait-for-postgres`:** Verify `postgres.enabled` or
  `externalPostgres.host`/`port`, and confirm `networkPolicy` allows egress from
  `core-migrate` to Postgres.
- **`core-api` / `model-gateway` / `ingest-worker` stuck in
  `wait-for-database-role`:** Inspect `kubectl logs job/<fullname>-migrate-r<rev>`
  to see why `core_api.bootstrap` failed (usually mismatched passwords or
  missing Secret keys).
- **`model-gateway` cannot reach external Ollama:** Add the Ollama host CIDR to
  `ollama.egressCidrs` (default `NetworkPolicy` blocks all non-listed egress).
- **SSE responses buffered or cutting off:** Ensure your Ingress controller
  honors proxy buffering disabled and `>= 300s` read timeouts.
- **Uninstall:** `helm -n llm-dev-kit uninstall ldk` (PVCs for Postgres/Ollama
  are retained by default so data is not lost accidentally).
