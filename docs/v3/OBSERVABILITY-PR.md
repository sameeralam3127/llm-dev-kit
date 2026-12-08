# feat(observability): integrate OpenTelemetry and self-hosted LLM observability stack

Base branch `v3`

## Summary

- Adds opt-in OTLP telemetry to Next.js, core-api, model-gateway, ingest-worker and MCP, with W3C propagation, safe structured Python events and explicit metadata filtering.
- Measures GenAI operations once at the provider boundary, including stream completion, cancellation, provider usage where available and native Ollama generation throughput.
- Measures RAG retrieval and ingestion stages. Migration 0011 lets asynchronous jobs link their processing traces to uploads.
- Adds the optional, self-hosted Collector, Prometheus, Tempo, Loki and Grafana profile with six provisioned dashboards. The base profile publishes Grafana on loopback and keeps OTLP private.
- Extends the existing admin health page and adds metrics for the current web rate limiters and v3 audit writes. PostgreSQL remains the authoritative audit store.

## Verification

- `make check` with disposable PostgreSQL and Chroma passed 692 Python and 329 web tests.
- `make build-web`, the default Compose smoke, and the Chromium first-admin → PDF → cited-answer journey passed using the repository's fake model.
- All five backend containers reached healthy. Live checks proved redaction, correlated Loki logs, service graph, exemplars, and acceptance of all 43 provisioned Grafana queries.
- Live v3 chat correlated web, core-api and model-gateway. A disposable PDF reached the indexed state and the ingestion metric reached Prometheus. Chat continued during a Collector outage, and model failure and client disconnect preserved the expected messages.
- Live rate-limit check from HTTP 429 and `Retry-After` to the provisioned Grafana panel.

## Security review

Sovereign SDKs only send to the local Collector or literal loopback. Export
is explicitly enabled, uses bounded background queues, and cannot block the
hot request path. The tests exercise both source and Collector redaction.
Admin authorization continues to run on the server and the PostgreSQL runtime
role tests cover append-only audit protection.

Runtime npm audit findings matched the v3 baseline. Collector and Loki image
scans reported no fixable high or critical findings. Grafana and Tempo image
scan results were inconclusive. The Prometheus scanner flagged an embedded
pseudo-version for CVE-2026-42154. The pinned release is outside the affected
versions listed by the [maintainer advisory](https://github.com/prometheus/prometheus/security/advisories/GHSA-8rm2-7qqf-34qm).

## Follow-up scope

Distributed v3 rate limits, the secure `lite` Compose cutover, API ingestion
job listing, runtime plugin management, Kubernetes and full v3 deployment
CI remain tracked at their roadmap milestones. Provider cost estimates need
a verified pricing and usage source.

Refs #16, #17, #47
