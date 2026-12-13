# Observability

LLM Dev Kit can send OpenTelemetry data to an optional self-hosted stack. The
application SDKs use OTLP. Prometheus stores metrics, Tempo stores traces, Loki
stores structured operational logs, and Grafana queries all three. PostgreSQL
remains the system of record for audit events and tenant data.

```mermaid
flowchart LR
    Browser --> Web[Next.js]
    Web --> Core[core-api]
    Core --> PG[(PostgreSQL and pgvector)]
    Core --> Gateway[model-gateway]
    Worker[ingest-worker] --> PG
    Worker --> Gateway
    Gateway --> Ollama
    Gateway -. "allowed cloud route" .-> Cloud[Cloud provider]
    Web -->|OTLP HTTP| Collector
    Core -->|OTLP gRPC| Collector
    Gateway -->|OTLP gRPC| Collector
    Worker -->|OTLP gRPC| Collector
    MCP[MCP stdio] -->|OTLP gRPC| Collector
    Collector --> Prometheus
    Collector --> Tempo
    Collector --> Loki
    Prometheus --> Grafana
    Tempo --> Grafana
    Loki --> Grafana
```

## Start the observability profile

Set the usual `AUTH_SECRET` and a new `GRAFANA_ADMIN_PASSWORD` of at least 16
characters in your local environment. Generate independent secrets with
`openssl rand -hex 32`. Grafana stores its initial admin password in its
persistent data volume. Use the Grafana UI to rotate it on an existing volume.

```sh
docker compose --profile observability up -d --build --wait
```

This starts the checked-in default application stack and the backend profile.
For source-run v3 development, start just the backends and opt into the
loopback OTLP listeners instead.

```sh
docker compose -f docker-compose.yml -f deploy/observability/compose.local.yml \
  --profile observability up -d --build --wait otel-collector prometheus tempo loki grafana
```

Open Grafana at `http://127.0.0.1:3001` and sign in as `admin`. The profile
provisions six dashboards in **LLM Dev Kit**. Set
`GRAFANA_URL=http://127.0.0.1:3001` on the web process to add the existing
Dashboards link to **Admin → Health & settings**. A remote operator can use an
SSH tunnel or an authenticated HTTPS reverse proxy. The browser reaches
Grafana independently of its LLM Dev Kit login.

The base profile publishes only Grafana on loopback. Exporters inside a
container use `otel-collector:4317` or `otel-collector:4318` on the private
observability network. The local overlay also attaches the Compose web service
to that network and publishes the two OTLP listeners and the Collector health
endpoint on loopback. Set `OTEL_SDK_DISABLED=false` in that environment to
observe the Compose web process. Plain `docker compose up -d` needs only the
application settings and leaves telemetry disabled by default.

## Run the v3 services from source

At this revision the checked-in base Compose file deploys v1. The v3 service
factories and worker are available for source runs while the secure `lite`
deployment is tracked in [the roadmap](ROADMAP.md#milestone-1--secure-core).
Use a disposable PostgreSQL 16 + pgvector database, install
`requirements-dev.txt`, run `npm ci` under `web/`, and apply the core schema
as its migration owner.

```sh
# From the repository root, with the Python virtualenv activated.
export PYTHONPATH="$PWD/services/devkit_common/src"
MIGRATION_DATABASE_URL="$OWNER_DSN" alembic -c services/core_api/alembic.ini upgrade head
```

Give `ldk_core_api`, `ldk_model_gateway`, and `ldk_ingest_worker` individual
login passwords on this development database. Set `CORE_DSN`, `GATEWAY_DSN`,
and `WORKER_DSN` to their respective connection URLs. The migration grants
their runtime permissions and the services check these roles at startup.
Generate separate values of at least 32 characters for `CORE_TOKEN`,
`WORKER_TOKEN`, `WEB_SERVICE_TOKEN`, and `API_KEY_PEPPER`. Share each
credential only with its caller and recipient. Run Ollama on loopback with
`llama3.1` and `nomic-embed-text` installed.

In separate terminals with those development variables set, run the following.
Keep access logs disabled for loopback source runs to avoid logging raw request
targets. Application JSON logging carries the request ID and any active trace.

```sh
# Common Python environment in each terminal.
export PYTHONPATH="$PWD/services/devkit_common/src"
export SOVEREIGN_MODE=true OTEL_SDK_DISABLED=false
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317 OTEL_EXPORTER_OTLP_PROTOCOL=grpc
export MODEL_GATEWAY_URL=http://127.0.0.1:8010

# Model gateway.
DATABASE_URL="$GATEWAY_DSN" CORE_API_TOKEN="$CORE_TOKEN" INGEST_WORKER_TOKEN="$WORKER_TOKEN" \
  OLLAMA_HOST=http://127.0.0.1:11434 \
  uvicorn model_gateway.main:app_from_env --factory --host 127.0.0.1 --port 8010 --no-access-log

# Core API.
DATABASE_URL="$CORE_DSN" MODEL_GATEWAY_TOKEN="$CORE_TOKEN" \
  API_KEY_PEPPER="$API_KEY_PEPPER" WEB_SERVICE_TOKEN="$WEB_SERVICE_TOKEN" \
  AUTH_JWKS_URL=http://127.0.0.1:3000/.well-known/jwks.json \
  AUTH_TOKEN_URL=http://127.0.0.1:3000/api/identity/token \
  uvicorn core_api.main:app_from_env --factory --host 127.0.0.1 --port 8030 --no-access-log

# Ingestion worker.
DATABASE_URL="$WORKER_DSN" MODEL_GATEWAY_TOKEN="$WORKER_TOKEN" python -m ingest_worker.main
```

For the web process, use the same `WEB_SERVICE_TOKEN` and your separate
`AUTH_SECRET`. A local SQLite web database works for a development smoke test
with PostgreSQL holding the v3 core data.

```sh
cd web
export DATABASE_URL=file:./observability-dev.db AUTH_URL=http://127.0.0.1:3000
export CORE_API_URL=http://127.0.0.1:8030 WEB_SERVICE_TOKEN
export GRAFANA_URL=http://127.0.0.1:3001 SOVEREIGN_MODE=true OTEL_SDK_DISABLED=false
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
npm run db:push
npm run dev -- --hostname 127.0.0.1
```

Sign up with a setup code to use the admin document upload, then ask a
question about the indexed document. For disposable validation with no model
weights, run the existing test-only Ollama stand-in on loopback in place of
Ollama. It does not return provider token counts.

```sh
python -c 'from http.server import ThreadingHTTPServer; from tests.e2e.fake_ollama_server import Handler; ThreadingHTTPServer(("127.0.0.1", 11434), Handler).serve_forever()'
```

Deployments that already run the MCP stdio entry point can give that process
the same Python OTLP environment. Install `ldk-core[telemetry]` alongside its
existing dependencies for OTLP export. The client text protocol continues to
use stdout. Telemetry uses the background OTLP exporter.

## Configuration

| Variable | Behavior |
| --- | --- |
| `OTEL_SDK_DISABLED` | Set `false` to enable OTLP. Default `true`. Missing or invalid exporter configuration leaves telemetry off. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | One endpoint per process for all of its supported signals. Use port 4317 for Python gRPC and 4318 for web HTTP/protobuf on the bundled Collector. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | Python supports `grpc`. Web supports `http/protobuf`. The web app adds `/v1/traces` and `/v1/metrics` to the base URL. |
| `OTEL_SERVICE_NAME` | Override the process's stable service name. Default is its entry point name. |
| `OTEL_RESOURCE_ATTRIBUTES` | Allowlisted deployment labels include `service.namespace`, `service.version` and `deployment.environment.name`. A generated per-process instance ID distinguishes replicas. |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Use `parentbased_traceidratio` with a ratio such as `0.1` for steady workloads. For validation, use `parentbased_always_on`. A sampled trace carries the same W3C trace ID through the synchronous service calls. |
| `OTEL_METRIC_EXPORT_INTERVAL` | Milliseconds between background metric exports. Compose web defaults to 15000. |
| `SOVEREIGN_MODE` | Default `true`. OTLP destinations are restricted to literal loopback and the private `otel-collector` service alias. Protect that alias and network in production. |
| `GRAFANA_URL`, `GRAFANA_PORT` | Optional admin link to Grafana and its local Compose port. The link is never used as a probe destination. |

## Follow a request

```mermaid
sequenceDiagram
    participant B as Browser
    participant W as Next.js
    participant C as core-api
    participant G as model-gateway
    participant M as Ollama
    B->>W: POST /api/chat
    W->>C: POST /v1/chat/completions with traceparent
    C->>G: Embedding call with traceparent
    G->>M: Embed
    C->>C: Hybrid retrieval, fusion, citations and prompt construction
    C->>G: Streaming chat with traceparent
    G->>M: Generate
    M-->>G: Deltas and provider usage where available
    G-->>C: Deltas
    C-->>W: Deltas, citations and completion
    W-->>B: Deltas and completion
```

An ingestion attempt has its own trace with a link to the upload trace where
available. Retries retain that link. A restarted worker can link a pending
job because PostgreSQL stores the validated W3C traceparent. Existing pending
jobs created before migration 0011 have no saved parent context.

In Grafana Explore, choose the data source for each query.

```promql
histogram_quantile(0.95, sum by (le, service_name) (rate(http_server_request_duration_seconds_bucket[5m])))
sum by (ldk_rate_limit_scope) (rate(ldk_rate_limit_rejections_total[5m]))
sum by (gen_ai_provider_name, gen_ai_token_type) (rate(gen_ai_client_token_usage_sum[5m]))
```

```logql
{service_name="core-api"} | trace_id = "paste-a-sampled-trace-id"
```

```traceql
{ resource.service.name = "core-api" && span.http.route = "/v1/chat/completions" }
{ resource.service.name = "model-gateway" && duration > 2s }
```

## What the metrics count

- Inference operation duration and outcome are measured at the provider
  boundary once per invocation. The observed first output is the first
  nonempty streaming delta. It includes provider and transport latency.
- Token usage records available provider counts as input or output observations.
  Shared ports relay text, so upstream API services do not count the same
  tokens. Ollama throughput uses its reported generated tokens and evaluation
  duration. Missing provider counts, timing, costs and SDK-internal retries
  are omitted. Allowlisted provider model IDs appear on metrics, with
  other values grouped as `other`.
- Retrieval and embedding histograms measure core-api stages. Retrieved
  chunk/document histograms record counts after fusion. The empty retrieval
  counter increments on a successful lookup with zero retrieved chunks.
- Ingestion exposes queue depth, active jobs, processing age, job outcomes and
  retries. Queue-depth gauges are snapshots of the shared queue per worker
  and the dashboard uses the maximum across replicas.
- The web trace covers chat, model listing, registration, token exchange,
  health and admin document operations. The Python HTTP spans use route
  templates for every observed service request.
- Security aggregates HTTP statuses, explicit rate-limit rejections,
  gateway sovereign denials, and successful v3 audit writes. Audit metadata
  and detailed user usage remain in the application databases.
- GenAI span and metric names follow the developing
  [OpenTelemetry GenAI conventions at v1.40.0](https://github.com/open-telemetry/semantic-conventions/tree/v1.40.0/docs/gen-ai).
  `ldk.*` instruments cover local operational details.

## Privacy, retention and availability

Instrumentation supplies explicit, bounded metadata. The Collector applies a
second allowlist to telemetry attributes and log bodies. The application
does not send HTTP headers, cookies, raw paths or query strings, SQL,
arguments, prompts, responses, document content, embeddings, tool payloads,
or exception messages to OTLP. Standard local JSON logging remains separate.
Loki holds safe Python operational events with trace/span context. Web error
logs can carry the sampled trace ID, and the admin health API exposes its
sampled trace ID only after its server-side admin check. Trace IDs and
request IDs are not Prometheus time series labels.

Trace sampling is independent of metrics. Keep logs and dashboards internal,
enable Grafana authentication, and restrict access to operators. The Compose
backend uses persistent volumes, seven-day retention and a 3 GB Prometheus
retention cap. The configured memory limits total about 2.5 GiB for telemetry
services before allowing for the applications and container overhead. Monitor
volume size separately, particularly for traces and logs.

If the Collector is unavailable, application requests continue. SDK exports
and retries are performed in the background with timeouts and bounded queues.
An outage can drop telemetry. The admin health page probes a configured local
Collector's readiness. Use Grafana's Platform dashboard for the backend scrape
checks and review the Collector logs when there is no data. Allow one metric
export interval and a batch flush before checking an empty panel.

With sovereignty explicitly disabled, a deployment can point SDKs at an
approved TLS-protected OTLP receiver. Route through a managed internal
Collector for stronger control over authentication and redaction. For
Kubernetes, keep OTLP on private Services with NetworkPolicies, separate
Grafana access, use Kubernetes Secrets and persistent volumes, and scale
Collectors independently. Helm and a supported v3 deployment remain tracked
in [#41](https://github.com/sameeralam3127/llm-dev-kit/issues/41) and the v3 roadmap.

## Verify

```sh
# With the backend running and its Grafana password in the environment.
python scripts/observability-smoke.py
# With the source-run app and a seeded disposable test account.
OBSERVABILITY_TEST_PASSWORD=demo-password-1 python scripts/observability-v3-check.py
# Exercise the current web token-exchange limiter on a disposable stack.
python scripts/observability-rate-check.py
```

The v3 check sends a test chat, looks up its trace across the three
services, correlates Loki logs and checks the inference metric in Prometheus.
The limiter check requires HTTP 429 with a valid `Retry-After` and a positive
value from the provisioned Grafana panel. Set `OBSERVABILITY_TEST_APP` or
`GRAFANA_URL` to the actual loopback origins when using alternate ports.

The profile instruments v3 service paths. v1 RAG, legacy LLM service and
Redis remain outside Python telemetry coverage. Distributed rate limiting,
cache-hit metrics, reranking, OCR, runtime plugin configuration, API job
listing in the admin console, alert routing, resource metrics, reliable cost
estimation and complete v3 deployment CI remain open. See
[the baseline checkpoint](OBSERVABILITY-CHECKPOINT.md).

References: [OpenTelemetry](https://opentelemetry.io/docs/),
[Prometheus](https://prometheus.io/docs/), [Grafana](https://grafana.com/docs/),
[Compute Central reference architecture](https://computecentral.in/monitoring-tools/opentelemetry-platforms/).
