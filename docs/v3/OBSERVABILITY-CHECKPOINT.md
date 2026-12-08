# v3 observability checkpoint

## Baseline

Reviewed the current GitHub `v3` head, `6bfdf3b` (#205), its branch history, open pull requests, README, contributing and security guidance, the v2 plan, the v3 roadmap, deployment manifests, Makefile, CI and runtime dependencies. The two open pull requests at review time, #206 and #207, target `main`. The local `main` checkout is separate from this work. No applicable `AGENTS.md` was present.

The v3 application exists in source. The Next.js server selects core-api when `CORE_API_URL` is configured. The Python entry points are the application factories in `core_api.main` and `model_gateway.main` and the process in `ingest_worker.main`. Core API authenticates and scopes requests, retrieves from PostgreSQL/pgvector, and calls model-gateway. Model-gateway enforces model egress policy and writes a PostgreSQL audit event before inference. The ingestion worker claims PostgreSQL jobs. At this revision the checked-in root Compose file still deploys the v1 services by default, with optional MCP and Ollama. The roadmap's `lite` startup command is ahead of the checked-in deployment.

| Requirement | Baseline | Evidence and plan |
| --- | --- | --- |
| Service IDs, JSON logs, authentication and health | Implemented | Shared correlation middleware, structured logging, service health handlers and the guarded admin APIs already exist. Add trace context alongside request IDs. |
| OTel initialization, OTLP, propagation and shutdown | Missing | The dependency on the OTel API in some manifests does not install an SDK pipeline. Add optional SDKs with bounded background exports and safe attributes. |
| GenAI metadata and streaming accounting | Partially implemented | Gateway authorization and audit exist. Provider adapters expose text to callers and receive usage upstream. Measure at that boundary, preserve contracts and leave unavailable usage empty. |
| RAG | Partially implemented | Core API uses embedding and PostgreSQL hybrid retrieval. Add stage timing and bounded counts. Cache, query rewriting and reranking have no v3 execution stage at this revision. |
| Ingestion | Partially implemented | Core API uploads to the Postgres queue and the worker parses, chunks, embeds and indexes. Instrument existing steps and retries. OCR and personal workspaces belong to later milestones. |
| MCP and plugin execution | Partially implemented | MCP has its own optional entry point. Instrument actual tool dispatch with operational metadata. Plugin lifecycle and marketplace depend on #18. |
| PostgreSQL and pgvector | Partially implemented | Data paths and audit safeguards exist. Add operation spans at selected adapter boundaries without SQL or binds. |
| Redis on the v3 execution path | Superseded by v3 architecture | PostgreSQL queues replace the proposed Redis ingestion queue. The checked-in Redis belongs to the v1 stack. An optional v3 cache remains a Milestone 3 decision. |
| Collector, Prometheus, Tempo, Loki and Grafana | Missing | Add a separately selectable, self-hosted backend profile with pinned images, local access, retention and bounded pipelines. |
| Provisioned dashboards and telemetry acceptance | Missing | Provision panels against emitted series. Add a repeatable path to query the backends and exercise the existing limiter. |
| Admin usage, audit, settings, jobs and plugin inventory | Implemented | PR #79 merged as `5953be2`. Existing usage, server-side role checks, audit viewer, console upload tracking, read-only inventory and `GRAFANA_URL` are the integration points. Add operational health and trace correlation without a second admin authorization layer. |
| Distributed rate limits | Blocked by another milestone | Current web limits are process-local. The v3 roadmap puts shared limits in Milestone 3 and treats Redis as optional. Instrument actual rejections and keep #16 open. |
| Authoritative audit protection | Implemented | Issue #55 closed via #182. The `0009` migration separates owner and runtime grants, and `test_runtime_roles.py` checks the boundary. Preserve this model. The admin viewer and model audit use distinct current stores. |
| Telemetry privacy and sovereign egress | Partially implemented | Third-party telemetry is disabled in application images and model routing enforces sovereign policy. Add explicit telemetry egress policy and source/Collector filtering. |
| Complete v3 Compose, Kubernetes and full-stack CI | Blocked by another milestone | Secure v3 Compose is Milestone 1 step g. Helm is tracked in #41. Issue #43 closed for the original replica test. A v3 telemetry journey is distinct. |

## Implementation order

1. Add safe OTLP instrumentation in the actual v3 entry points and provider boundaries, with deterministic tests for privacy, context and streaming. Refs #16, #47.
2. Provision the optional backend profile and dashboards. Verify configuration, then verify data delivery against running backends where Docker is available. Refs #16, #47.
3. Surface configured observability health in the existing admin page. Exercise the existing unauthorized, non-admin and admin cases. Refs #17.
4. Document local startup, privacy controls, metric contracts and validation. Keep distributed limits, runtime plugin settings, v3 cutover and full v3 deployment CI tracked at their roadmap milestones. Refs #15, #16, #17, #18, #41, #47.

Sources: [#16](https://github.com/sameeralam3127/llm-dev-kit/issues/16), [#17](https://github.com/sameeralam3127/llm-dev-kit/issues/17), [#47](https://github.com/sameeralam3127/llm-dev-kit/issues/47), [#55](https://github.com/sameeralam3127/llm-dev-kit/issues/55), [#79](https://github.com/sameeralam3127/llm-dev-kit/pull/79), [#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15), [#18](https://github.com/sameeralam3127/llm-dev-kit/issues/18), [#41](https://github.com/sameeralam3127/llm-dev-kit/issues/41), [#43](https://github.com/sameeralam3127/llm-dev-kit/issues/43).
