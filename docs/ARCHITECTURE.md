# Architecture

LLM Dev Kit is evolving from the runnable v1 Compose stack to the v3 secure,
workspace-aware architecture. Both code paths are in this repository, but only
the v1 stack is currently wired into `docker-compose.yml`. The distinction is
intentional: do not deploy the v3 services until roadmap step g supplies the
v3 Compose profile, secrets, network isolation, and end-to-end tests.

| | Current runnable stack (v1) | v3 target |
| --- | --- | --- |
| Entry point | Nginx on `:8080` | Edge proxy, the only published port |
| Chat and retrieval | `rag-service` + Redis + Chroma | `core-api` + Postgres/pgvector |
| Model access | `llm-service` | `model-gateway`, the only model caller |
| Ingestion | HTTP path in `rag-service` | `ingest-worker` over a Postgres job queue |
| Identity and tenancy | Auth.js, per-user chat history in SQLite | Signed identity plus workspace-scoped access in Postgres |
| Network policy | Compose default network | Internal network; model gateway is the controlled egress point |

## Current runnable stack (v1)

`docker compose up` starts the following architecture. Nginx is the only
published service and binds to `127.0.0.1:8080` unless `GATEWAY_BIND` is set.

```mermaid
flowchart LR
  B[Browser / OpenAI SDK] --> N[Nginx :8080]
  N --> W[web\nNext.js 16, Auth.js, SQLite]
  N --> R[rag-service\nRAG and OpenAI API]
  N --> L[llm-service\nmodel routing]
  R --> C[(ChromaDB)]
  R --> RD[(Redis cache)]
  R --> L
  L --> O[Ollama]
  L -. optional cloud providers .-> CP[OpenAI / Gemini / Anthropic]
  M[MCP client] --> MS[mcp-service]
  MS --> R
  MS --> L
```

### Routing

| Public path | Upstream |
| --- | --- |
| `/` and web-owned `/api/*` routes | `web` |
| `/v1/*` and `/api/rag/*` | `rag-service` |
| `/api/llm/*` | `llm-service` |

Nginx disables proxy buffering for streaming responses. It shows a startup page
only for page navigations, handled by the catch-all `location /`, when the `web`
container is unavailable. Every API route keeps real upstream status codes:
`/v1/*`, `/api/rag/*` and `/api/llm/*`, and also the web app's own `/api/*`
routes, which have a `location /api/` of their own with no page rewrite. A
failed or slow web response on those routes reaches the client as `502`, `503`
or `504`. The longer `/api/rag/` and `/api/llm/` prefixes still win over
`/api/`. `scripts/gateway-failure-check.sh` stops `web` on a live stack and
proves both behaviours; CI runs it after the smoke test.

## Known limits of the v1 stack

Found in the 2026-11-14 review and each tracked by an issue. A row marked
**Fixed** is already on `main`; every other row is still open.
"Reproduced" means observed on a running stack; "in code" means established by
reading the source.

| Limit | Status | Issue |
| --- | --- | --- |
| State lives in three places: SQLite (users, chats, keys, audit, upload jobs), Chroma (the document index) and Redis (a disposable answer cache). Nothing backs them up or restores them together | In code | [#89](https://github.com/sameeralam3127/llm-dev-kit/issues/89) |
| One shared document index: separation between users ends before retrieval. This is stated in the README, and is by design until workspaces arrive in v3 | In code | [#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15) |
| Concurrent sends to one chat fail with `500` and the message is lost (a transaction times out under SQLite). Message positions are also not a database invariant | **Reproduced** (2, 3, 5 and 10 simultaneous sends) | [#82](https://github.com/sameeralam3127/llm-dev-kit/issues/82) |
| The answer cache was keyed by question and model only, so an upload that did not go through the admin console left stale answers for up to an hour. A vector-store outage also answered from general knowledge as if no documents matched | **Fixed**: cache keys carry a document revision that every ingest and index clear bumps, and a retrieval failure is now a `503`. A relevance floor for retrieval is tracked in [#80](https://github.com/sameeralam3127/llm-dev-kit/issues/80) | [#6](https://github.com/sameeralam3127/llm-dev-kit/issues/6) |
| The web app's failed API calls looked like `200` pages at the gateway, hiding outages and backpressure from clients, monitors and retries | **Fixed**: the web app's `/api/*` routes have their own gateway location and return the real `502`, `503` or `504`; only page navigations get the starting page. A live-stack check in CI proves it | [#92](https://github.com/sameeralam3127/llm-dev-kit/issues/92) |
| Invalid API keys share, and can exhaust, the token-exchange limit | In code | [#93](https://github.com/sameeralam3127/llm-dev-kit/issues/93) |
| A failed `/v1` stream reports its error as ordinary text followed by a normal stop marker | In code | [#81](https://github.com/sameeralam3127/llm-dev-kit/issues/81) |
| `ALLOW_LEGACY_ANONYMOUS` makes unauthenticated callers administrators when set | **Fixed in 2.0.0**: the setting is gone; a call without a valid credential gets `401` everywhere but `/health` | [#88](https://github.com/sameeralam3127/llm-dev-kit/issues/88) |
| Plugins run inside their host service, with its permissions. Their manifests are disclosure, not a sandbox | Documented; no issue tracks isolation. The marketplace in [#18](https://github.com/sameeralam3127/llm-dev-kit/issues/18) is deferred until it exists | None |
| Model access is not forced through one gateway in v1, so sovereign mode cannot be enforced there | In code | [#13](https://github.com/sameeralam3127/llm-dev-kit/issues/13) |

The v3 target below removes the first, second, fourth and last rows by design:
one system of record, workspace-scoped retrieval, no shared answer cache, and a
mandatory model gateway. It does not remove the need for the database to
enforce message ordering, so [#82](https://github.com/sameeralam3127/llm-dev-kit/issues/82)
applies there too.

## v3 target architecture

The v3 services and their migrations are implemented in the repository, but
they are not yet in the default Compose file. Their contract is defined in
[the v3 roadmap](v3/ROADMAP.md).

```mermaid
flowchart LR
  B[Browser] --> E[edge\nonly published port]
  SDK[SDK / API key] --> E
  E --> W[web\nNext.js + identity]
  E --> C[core-api\nauth, workspaces, chat, retrieval]
  W -->|signed user identity| C
  C --> PG[(Postgres 16 + pgvector)]
  C -->|model request| G[model-gateway]
  I[ingest-worker] -->|claim jobs| PG
  I -->|embeddings| G
  G -->|audit event| PG
  G --> O[Ollama]
  G -. refused in sovereign mode .-> CL[Cloud model providers]

  subgraph internal [internal network]
    W
    C
    I
    PG
    O
  end
```

### v3 responsibilities

- **core-api** authenticates sessions and workspace API keys, resolves every
  request to user, workspace, and scopes, performs hybrid retrieval, and
  serves `/v1/models` and `/v1/chat/completions` over SSE.
- **ingest-worker** claims Postgres jobs with `FOR UPDATE SKIP LOCKED`, parses
  PDFs, chunks them, requests embeddings, and atomically replaces a document's
  chunks.
- **model-gateway** authenticates internal callers, applies sovereign-mode
  egress rules before a model request, and records each permitted request in
  the audit log.
- **Postgres with pgvector** is the system of record for workspaces, API keys,
  documents, jobs, chunks, provenance, and audit events. Retrieval filters by
  `workspace_id` in SQL.

## Operational boundaries

- Every currently public endpoint goes through Nginx; backend data services
  are not published as host ports.
- v3 makes authentication and workspace authorization mandatory for `/api/*`
  and `/v1/*`. A personal workspace API key is stored as a prefix plus a
  server-peppered HMAC, never plaintext.
- `SOVEREIGN_MODE=true` is the v3 default, in model-gateway and in today's
  llm-service. It refuses cloud providers and Ollama cloud models before any
  prompt can leave the network, and neither service imports a cloud client
  library. Both use the same rule, `ldk_core.egress`. Callers' own cloud keys
  are refused unless `ALLOW_REQUEST_API_KEYS=true`.
- Telemetry is off in every image: `DO_NOT_TRACK`, Next.js, chromadb's
  client, huggingface_hub, the OpenTelemetry SDK and LiteLLM.
- The v3 Compose profile will run internal containers on an `internal: true`
  network and use Docker secrets, read-only filesystems, healthchecks, image
  scanning, and an SBOM before it is considered deployable.
