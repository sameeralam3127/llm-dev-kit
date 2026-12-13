# v3 Roadmap — a secure, sovereign AI chat kit

> **Status: Milestone 1 complete, steps (a) to (g) implemented; release planned for
> February 2027.** The five decisions were settled on 2026-10-21 (see
> [Decisions](#decisions)). The v2 line is finished: everything it built shipped
> in v1.0.0, and its plan, [docs/v2/PLAN.md](../v2/PLAN.md), stays the record of
> how. Work happens on the `v3` branch, which is kept in sync with `main`.

## Releases

| Release | When | What |
| --- | --- | --- |
| [v1.0.0](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.0.0) | 2026-10-25 | First release: the v2 stack, the admin console, and the v3 services in the repository (not yet in Compose) |
| 1.1.0 | Next | Security and correctness fixes for the v1 stack: sign-up and sign-in (#56, #60, #58), uploads and models (#54, #52), browser and gateway (#77, #92, #93), dependencies (#85; the frontend upgrade in #75 is already merged), the legacy anonymous guard (#88), chat reliability (#82, #81, #6), and the project's own security basics (#86, #87) |
| 1.2.0 | After 1.1.0 | Foundations and reliability: a guided quick start (#91), backup and restore (#89), property-based and browser tests (#90), and the v1 reliability fixes #35, #36 and #37 |
| 2.0.0 ("v3") | February 2027 | Milestone 1 in Compose: Postgres and pgvector, workspaces, model-gateway with sovereign mode |

Versions follow [Semantic Versioning](https://semver.org) strictly, and the
commits decide them: release-please reads the Conventional Commits since the
last release (see [CHANGELOG.md](../../.github/CHANGELOG.md)).

- **The security release** is 1.1.0 because it adds behaviour as well as fixes
  (for example, the first-admin setup code for #60 is a new setting, a `feat:`).
  Had it been fixes only, it would be 1.0.1.
- **"v3" is the name of this plan, not a version number.** It replaces the
  storage layer incompatibly, so it ships as the next major version, 2.0.0.
- **No version is forced** with `Release-As`; that footer is only for
  correcting a mistake.

## Direction after the 2026-11-14 review

A deep review of the repository checked each finding against the code (and ran
the most serious one on a live stack). It supports the plan above and changes
its emphasis in four ways.

1. **Fix the shipped stack first.** Users run v1 today. The 1.1.0 list is the
   verified set of problems in it, and it comes before more v3 scope.
2. **One system of record is the right target.** Postgres with pgvector,
   workspace-scoped retrieval and a mandatory model gateway remove the largest
   structural limits (see "Known limits" in [ARCHITECTURE.md](../ARCHITECTURE.md)).
   Nothing in the review argues for a different architecture.
3. **Cutover: opt-in first, then the default (decided November 2026).** v1
   stays the default `docker compose up` while v3 runs beside it as
   `--profile lite`, with its own Postgres. A migration script copies accounts,
   chats and keys from SQLite and leaves the v1 data untouched, so going back
   means switching profiles. 2.0.0 makes v3 the default. This was chosen over a
   per-workspace staged switch (more reversible, but too many steps for
   February) and a one-shot migration (no way back without a backup).
4. **Defer scale and ecosystem work until v3 ships.** The 10,000-user target and
   any-cloud hosting ([#53](https://github.com/sameeralam3127/llm-dev-kit/issues/53)),
   the Helm chart ([#41](https://github.com/sameeralam3127/llm-dev-kit/issues/41)),
   cloud deployment guides ([#42](https://github.com/sameeralam3127/llm-dev-kit/issues/42))
   and the plugin marketplace ([#18](https://github.com/sameeralam3127/llm-dev-kit/issues/18))
   are promises that are expensive to keep and untested. The findings from #53
   that are real bugs (#92, #93) are pulled forward into 1.1.0; the rest waits.

**Product direction is not decided here.** The review proposed a sharper
audience: small teams with sensitive documents who want answers they can trace
to a page and proof of where data did and did not go. That is a hypothesis,
not a finding. It has not been tested with any user. Before changing the name,
the README's pitch or the scope, talk to a handful of people in that group.
Until then the project keeps its name and its current description.

## Vision

LLM Dev Kit v3 is a **security- and sovereignty-focused, local-first AI chat
kit** that any organisation can run on its own machine or network with Docker,
using its own models. Nothing leaves the network unless an administrator allows
it, every request is authenticated and attributed, and every model call is
audited.

It is also a **learning project**: each layer should be understandable on its
own, so clarity beats cleverness. Every milestone step ends with a short
explanation of the concept it teaches.

## Architecture decisions

These are fixed for v3. The right-hand column says what changes from today.

| # | Decision | Change from today |
| --- | --- | --- |
| 1 | **Postgres 16 + pgvector is the single system of record**: users, workspaces, chats, documents, chunks, jobs and the audit log. Redis becomes optional. | ChromaDB and SQLite leave the default stack. (Qdrant and Kafka were already removed in v2.) |
| 2 | **Background jobs run on a Postgres-backed queue** (`SELECT … FOR UPDATE SKIP LOCKED`) behind a `JobQueue` port. | Ingestion moves out of the HTTP request. No Kafka. |
| 3 | **Five services.** `edge` (nginx or Caddy) is the only published port. `web` stays Next.js, on Postgres. `core-api` replaces rag-service. `model-gateway` replaces llm-service and is the only service that may call a model. `ingest-worker` runs one pipeline for every source. | rag-service and llm-service are merged or renamed; ingest-worker is new. |
| 4 | **Every API route requires authentication**, `/v1` included. GitHub webhooks use an HMAC signature only. Every request resolves to *(user, workspace, scopes)* before any work. | Authentication exists since v2 Phase 4. Workspaces and per-workspace scopes are new. |
| 5 | **Tenancy by workspace.** Every document, chunk and conversation belongs to one, and retrieval filters by `workspace_id` in the SQL `WHERE` clause, never afterwards in Python. | Today the document index is shared by every user. |
| 6 | **Egress isolation.** Every container sits on an `internal: true` network except model-gateway. With `SOVEREIGN_MODE=true`, model-gateway refuses every non-local model and makes no outbound calls. | New. Sovereign mode was planned as v2 Phase 3. |
| 7 | **Ports and adapters** in every Python service: `api/` (parse → authorize → delegate → serialise), `domain/` (pure, no I/O), `services/`, `ports/`, `adapters/`, `config.py`. | Extends the v2 `ldk_core` ports and plugin registry instead of replacing them. |
| 8 | **One streaming protocol (SSE), one error envelope, `X-Request-Id` on every hop.** | The envelope and request ids exist already. Internal streams move from NDJSON to SSE. |

### Target shape

```mermaid
flowchart LR
  B[Browser] --> EDGE
  SDK[Scripts and SDKs] -->|API key| EDGE
  EDGE[edge<br/>only published port] --> WEB[web<br/>Next.js]
  EDGE -->|/v1, /api| CORE[core-api<br/>auth, chat, retrieval, /v1]
  WEB -->|user identity| CORE
  CORE -->|jobs| PG
  WORKER[ingest-worker<br/>parse, chunk, embed] -->|claim jobs| PG
  CORE --> GW[model-gateway<br/>the only model caller]
  WORKER -->|embeddings| GW
  GW -->|audit every call| PG[(Postgres 16<br/>+ pgvector)]
  GW --> OL[Ollama]
  GW -. blocked in sovereign mode .-> CLOUD[Cloud models]

  subgraph internal [internal network, no route out]
    WEB
    CORE
    WORKER
    PG
    OL
  end
```

## Milestone 1 — Secure core

The smallest stack that is secure, tenant-isolated and sovereign end to end.

### Scope

1. **Schema.** Postgres + pgvector, with Alembic migrations for these tables:
   - `workspaces`, `users`, and `memberships` (role: owner | editor | reader);
   - `api_keys` (prefix, hash, scopes, expires_at, revoked_at);
   - `documents` (workspace_id, source_type, source_uri, content_hash, status);
   - `chunks` (document_id, workspace_id, ord, text, tsv, `embedding vector(768)`,
     embed_model, metadata jsonb);
   - `ingestion_jobs` (state, attempts, run_after, last_error);
   - `conversations`, and `messages` (parent_id, retrieved_chunk_ids, tokens_in,
     tokens_out);
   - `audit_events` (actor, workspace_id, action, resource, model, egress).
2. **core-api.**
   - API keys stored as a prefix plus a hash, never in plaintext.
   - `POST/GET/DELETE /api/v1/workspaces/{id}/api-keys`, `POST /api/v1/documents`
     (upload), `GET /api/v1/documents` and `DELETE /api/v1/documents/{id}`
     (owners only; chunks, upload and job cascade with the document).
   - `/v1/models` and `/v1/chat/completions`, streaming over SSE.
   - **Hybrid retrieval:** the pgvector cosine top-k and the Postgres full-text
     top-k, fused with Reciprocal Rank Fusion. Every answer returns its sources.
3. **ingest-worker.**
   - Extracts PDF text (the current extractor, behind a `Parser` port), chunks
     it, and embeds the chunks through model-gateway.
   - Replaces a document's chunks atomically, in **one** transaction.
   - Idempotent on `content_hash`.
   - Retries with backoff, then marks the job `failed`.
4. **model-gateway.** Keeps today's Ollama and LiteLLM routing, adds
   `SOVEREIGN_MODE` enforcement, and writes an audit event for every model call,
   recording whether it left the network.
5. **web.** Prisma moves to Postgres. The chat provider calls core-api `/v1`
   with a service credential plus the signed-in user's identity. No UI redesign.
6. **Compose.**
   - A `lite` profile (edge, web, core-api, model-gateway, ingest-worker,
     postgres, ollama), started with `docker compose --profile lite up`.
   - Secrets come from Docker secrets files, not environment variables.
   - Every service runs non-root, on a read-only root filesystem, with a
     healthcheck.
7. **Docs.**
   - ARCHITECTURE.md rewritten for v3, with Mermaid diagrams.
   - ADRs: `0001-postgres-over-qdrant-chroma-kafka`, `0002-auth-at-edge-and-core-api`
     and `0003-egress-isolation`.
   - Remove the drift: no Streamlit or static-UI mentions.

### Build order

Each step ends with a pause for review and a short explanation of what it
teaches.

| Step | Builds | Concept it teaches | Status |
| --- | --- | --- | :---: |
| a | Schema and migrations | pgvector indexes (HNSW), generated `tsvector` columns, least-privilege database roles | ✅ |
| b | Authentication and API keys | Resolving every request to *(user, workspace, scopes)*; hashing secrets | ✅ |
| c | Ingestion | `FOR UPDATE SKIP LOCKED`, idempotency, atomic replace in one transaction | ✅ |
| d | Retrieval and chat | Hybrid search and Reciprocal Rank Fusion; citations | ✅ |
| e | model-gateway sovereignty | Egress by construction, not by policy; audit trails | ✅ |
| f | Web integration, in the sub-steps below | Moving Prisma from SQLite to Postgres; acting on a user's behalf. Also fixes #51 | ✅ |
| g | Compose, CI and docs | Docker secrets, read-only filesystems, image scanning, SBOMs. Also fixes #55 | ✅ |

#### Step (f) sub-steps

Each is one pull request into `v3`, reviewed before the next starts. v1's
SQLite path keeps working throughout.

| Sub-step | Builds |
| --- | --- |
| f1 | core-api accepts only real user sessions: v2 personal keys and tokens exchanged from them get 401 (#51) |
| f2 | Acting on a user's behalf: the chat provider calls core-api `/v1` with the user's session token and workspace when `CORE_API_URL` is set, and rag-service otherwise |
| f3 | Prisma on Postgres: a Postgres variant of the schema in its own `app` schema, chosen at build time, so the `lite` web image uses Postgres and the default image stays on SQLite |
| f4 | One shared team workspace, as in v1 (decided November 2026): core-api keeps every web user's role there in step through an internal call only the web app's service token can make (f4a). Then the admin documents page uploads to, lists from and removes from `/api/v1/documents` in it, and the health page checks core-api, its models and its plugins instead of the rag-service (f4b). Personal workspaces wait for Milestone 4 |
| f5 | Migration (`scripts/migrate_sqlite_to_pg.py`): a script that copies users, accounts, chats, messages and API keys from SQLite to Postgres, idempotent and read-only on the SQLite side. v1 keeps only chunks, not the original PDFs, so documents are re-uploaded (or exported as text and re-ingested) |

### Definition of done

- **Mandatory tests**, against a real Postgres via testcontainers:
  - a user in workspace A can never retrieve workspace B's chunks;
  - every unauthenticated request to `/v1` and `/api/*` returns 401;
  - `SOVEREIGN_MODE=true` blocks a cloud model request and records no egress;
  - re-ingesting the same file creates no duplicate chunks;
  - a failed job retries, then lands in `failed` with `last_error` set.
- Unit tests for domain logic and services.
- Web: `npm run typecheck && npm run lint && npm run build` pass.
- CI: lint, tests, a Trivy image scan that fails on HIGH or CRITICAL, and an SBOM
  from Syft.
- **End to end, from a fresh clone:** `docker compose --profile lite up`, create
  an account, upload a PDF, ask a question and get an answer with citations,
  with no outbound network calls in sovereign mode.

### New dependencies (each justified)

| Package | Why |
| --- | --- |
| `psycopg[binary,pool]` 3 | The standard library has no Postgres driver. Queries stay plain SQL, so SKIP LOCKED and RRF are readable. |
| `alembic` (brings SQLAlchemy core) | Schema migrations, as decided. |
| `testcontainers[postgres]` (development only) | Integration tests against a real Postgres. |
| `argon2-cffi` | Only if decision 2 keeps argon2. |

No pgvector Python package (vectors are passed as SQL literals) and no queue
library (the queue is plain SQL).

## Decisions

Settled on 2026-10-21; each took the recommendation.

| # | Question | Decision |
| --- | --- | --- |
| 1 | **Who owns which tables?** Prisma already owns users, sessions, chats, messages and API keys. | One database, two schemas. Prisma owns identity and chat history in `app`, and Alembic owns everything new in `core`. core-api's `messages` records each answer's provenance rather than a second copy of the history. |
| 2 | **Identity, and how API keys are hashed.** | Keep the web app as the token issuer (v2 Phase 4). Move workspace-scoped API keys to core-api, hashed with HMAC-SHA-256 and a server-side pepper. argon2 protects low-entropy passwords; for random 256-bit keys it adds a slow verification to every request and a dependency, and protects nothing extra. |
| 3 | **Where Ollama runs in `lite`.** An `internal: true` network also cuts off the host, so model-gateway cannot reach a host Ollama from it. | Ollama as a container on the internal network: sovereign by construction, but CPU-only on macOS. Document host Ollama as a faster mode where sovereignty is enforced only in code. Either way, refuse Ollama's `-cloud` models in sovereign mode: those leave the machine through Ollama itself. |
| 4 | **Existing data.** | Ship a one-shot SQLite → Postgres script for accounts and chats, and re-ingest documents (the Chroma index is not migrated). |
| 5 | **v3 and the v2 plan.** | v3 supersedes the open v2 phases: sovereign mode (#13), per-user ingestion (#15) and limits and audit (#16) fold into Milestones 1–3 and are relabelled. Tag the current `main` as `v2-archive` locally; it does not match the `v*.*.*` publish pattern. |

Two smaller adjustments: Trivy should run with `--ignore-unfixed`, or CI fails on
day one from CVEs in the stock base images that have no fix yet. And moving
internal streams to SSE changes `/api/rag/chat/stream` from NDJSON, which goes in
MIGRATION.md.

## Later milestones (proposed)

Out of scope for Milestone 1, in a suggested order. Each becomes its own plan
when its turn comes.

### Milestone 2 — Better ingestion
- Docling for layout-aware parsing, with OCR for scanned PDFs, behind the
  `Parser` port.
- The GitHub connector, rewritten: HMAC-signed webhooks feeding the same
  ingestion pipeline.
- A reranker after hybrid retrieval.
- Object storage (MinIO, or S3 in the cloud) for original files, so documents
  can be re-indexed.
- More loaders: text and Markdown (#29).

### Milestone 3 — Operate at scale
- Rate limits per user and per IP, shared across replicas instead of held in each process (#16).
- An `observability` profile: OpenTelemetry, Prometheus, Grafana, with the
  audit log visible to admins.
- An optional Redis cache.
- An optional Kafka adapter behind the `JobQueue` port, for high-volume
  ingestion.
- Published, multi-arch images and faster start-up (#19, #38).
- Kubernetes and Helm (#41), cloud deployment guides (#42), and an end-to-end CI
  test of the full stack (#43).

### Milestone 4 — Organisation-ready
- Single sign-on with any OIDC provider, building on the existing Keycloak
  profile (#40, #30).
- Workspace administration in the admin page (#17).
- Branding: name, logo, assistant name (#39).
- Retention policies, log rotation, backups, restore and wipe (#44, #13).
- `PRIVACY.md` and a data-flow statement per profile.

### Milestone 5 — Assistants
- Agents with tool calling, through the existing MCP tools.
- Long-term memory.
- Voice.
- Multimodal input.

## Existing issues and where they land

| Issue | Lands in |
| --- | --- |
| #35 large-PDF ingestion, #36 race conditions, #37 the `/v1` pipeline and answer cache | **v1 fixes**, targeted at 1.2.0. v3 replaces this code (the ingest-worker batches embeddings, core-api has one pipeline, Chroma goes away), but v1 users run the current code until 2.0.0 and need these first. Fix them in v1 only where the change is small; do not build v1 features that v3 deletes |
| #13 sovereign mode, #15 per-user documents, #16 rate limits and audit | Milestone 1 builds the core; Milestones 2 and 3 finish them |
| #51 v2 keys accepted as sessions, #55 audit-log role | Milestone 1, steps f and g |
| #82 message ordering, #81 stream errors, #6 cache and grounding | 1.1.0; #82 also applies to v3's Postgres schema |
| #92 gateway masks failures, #93 token-exchange lockout | 1.1.0 |
| #85 vulnerable dependencies, #87 repository automation, #88 legacy anonymous, #86 SECURITY.md | 1.1.0 (the removal of the anonymous flag in #88 is 2.0.0) |
| #84 locked dependencies and SBOM, #83 release automation | After 1.1.0 |
| #91 guided quick start, #89 backup and restore, #90 property and browser tests | 1.2.0 |
| #80 RAG evaluation suite | With Milestone 2 (better ingestion) |
| #56, #58, #59, #60, #52, #54, #49 (item 1) | v1.1.0, on `main` |
| #72 workspace membership management | Milestone 4; the schema has roles, but member administration is not implemented yet |
| #73 atomic workspace API-key limit | Milestone 1; fix before multi-replica core-api deployment |
| #74 conversation provenance ownership | Milestone 1; scope external conversation IDs by user as part of web integration |
| #75 vulnerable frontend dependencies | Fixed on `v3` in `8fd3d2d`; cherry-pick to `main` for 1.1.0 |
| #53 scaling plan | Milestone 3; its two bug findings (5xx masked as 200, shared token-exchange bucket) go into v1.1.0 |
| #19, #38, #41, #42, #43 | Milestone 3 (#43 is started: CI now smoke-tests the whole Compose stack) |
| #17, #18, #30, #39, #40, #44 | Milestone 4 |
| #31 web health endpoint, #32 MCP client reuse, #33 CONTRIBUTING, #34 cloud model badge | Independent, good first issues, any time |
| #28 rate-limit header, #50 LiteLLM price list, #57 open redirect | Fixed (#46, #61, #62) |

## How we work

- One milestone step at a time, paused for review, with small commits and
  Conventional Commit titles.
- No new dependency without a one-line justification; prefer the standard
  library.
- Never commit secrets, real keys or `.env` files.
- If a decision here turns out to be wrong, say so before building on it.
