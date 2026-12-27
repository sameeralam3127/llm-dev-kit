<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/public/brand/logo-mark-white.svg">
  <img src="web/public/brand/logo-mark.svg" alt="" width="72" height="72">
</picture>

# LLM Dev Kit

**A private, local-first, sovereign AI workspace you can self-host with Docker.**

Ask questions in plain language and get cited answers grounded in your own
documents, powered by models running on your machine (or opt-in cloud
providers). Invite your team with accounts, roles, and single sign-on, and
connect scripts and agents through an OpenAI-compatible `/v1` API and MCP.

[![License: MIT](https://img.shields.io/badge/License-MIT-2563eb.svg)](LICENSE)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-local%20models-black)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![OpenAI compatible](https://img.shields.io/badge/API-OpenAI%20compatible-412991)

[Quick start](#quick-start) · [Tour](#a-quick-tour) · [Features](#features) · [Use it from code](#use-it-from-code) · [Architecture](#how-it-works) · [Docs](#documentation)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.jpg">
  <img src="docs/images/chat.jpg" alt="LLM Dev Kit answering a question from an indexed PDF, with the chat history in the sidebar" width="100%">
</picture>

</div>

---

## Why LLM Dev Kit

- **Private and sovereign by default.** Chat and embeddings run on
  [Ollama](https://ollama.com) on your own machine. `SOVEREIGN_MODE=true`
  blocks outbound cloud calls and `-cloud` models unless an admin explicitly
  opts in.
- **Grounded answers you can verify.** Upload PDFs, Word (`.docx`), text, or
  Markdown files and get answers cited back to the exact retrieved passages.
  Cached answers invalidate automatically when documents change.
- **Ready for a team.** Accounts, roles (`admin`, `user`, `viewer`), personal
  and workspace API keys, single sign-on with GitHub, Google, or any OpenID
  Connect provider, and an admin console for people, keys, documents,
  observability, plugins, and health.
- **Open at every seam.** An OpenAI-compatible `/v1` API works with the OpenAI
  SDK and LangChain. An MCP server plugs into Claude Desktop and other agents.
  Model providers, embedders, vector stores, loaders, chunkers, auth, and tools
  are swappable plugins behind typed interfaces with contract tests.
- **MIT licensed and self-contained.** No paid tier, no telemetry, no lock-in,
  and multi-arch container images (`linux/amd64` and `linux/arm64`) ready to
  run from a single file.

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2 and
[Ollama](https://ollama.com/download) running on the host.

First, pull the default local models (once, about 5 GB):

```bash
ollama pull llama3.1
ollama pull nomic-embed-text
```

### Single-file install (no clone, no build)

Download one file and pull the published multi-arch images (`linux/amd64` and
`linux/arm64`) from Docker Hub:

```bash
curl -fsSL https://raw.githubusercontent.com/sameeralam3127/llm-dev-kit/main/deploy/compose.standalone.yml -o compose.yml
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
docker compose pull && docker compose up -d --wait
```

Override the tag or registry with `LDK_IMAGE_TAG` (e.g. `1.4.0`) and
`LDK_REGISTRY` (defaults to `docker.io/sameeralam3127`; `ghcr.io/sameeralam3127`
is deprecated and kept for one release). See
[`docs/v2/MIGRATION.md`](docs/v2/MIGRATION.md) for registry migration notes.

### One command (from source)

```bash
git clone https://github.com/sameeralam3127/llm-dev-kit.git
cd llm-dev-kit
make quickstart        # or: QUICKSTART_PULL=1 make quickstart, to pull missing models
```

It checks Docker, Ollama, and the required models, writes `.env` with a
generated `AUTH_SECRET` if missing, starts the stack, uploads
[`samples/quickstart.pdf`](samples/quickstart.pdf) as a throwaway account, and
prints a cited answer with per-step timings.

### Hardened v3 stack (Postgres 16 + pgvector)

To run the v3 secure core (`edge`, `web`, `core-api`, `model-gateway`,
`ingest-worker`, Postgres 16 + pgvector, and Docker secrets under `/run/secrets/`):

```bash
scripts/init-secrets.sh
docker compose -f compose.lite.yml up -d --build --wait
```

For the published-image equivalent, use [`deploy/compose.yml`](deploy/compose.yml).
Layer [`compose.cloud.yml`](compose.cloud.yml) (or
[`deploy/compose.cloud.yml`](deploy/compose.cloud.yml)) only when explicitly
enabling outbound egress for cloud providers.

### Kubernetes (Helm)

Deploy the hardened v3 stack on Kubernetes using
[`deploy/helm/llm-dev-kit`](deploy/helm/llm-dev-kit):

```bash
scripts/init-k8s-secrets.sh ldk llm-dev-kit
helm upgrade --install ldk deploy/helm/llm-dev-kit \
  --namespace llm-dev-kit \
  --set config.publicUrl=https://llm.example.com \
  --set 'ingress.hosts[0].host=llm.example.com' \
  --wait
```

Secrets stay in Kubernetes Secrets mounted under `/run/secrets/`, default
`NetworkPolicy` rules enforce sovereign-mode egress isolation, and HPAs scale
`core-api` and `ingest-worker`. See
[`docs/deploy/kubernetes.md`](docs/deploy/kubernetes.md) for upgrades, managed
Postgres/Redis, GPU Ollama, and `scripts/smoke-k8s.sh`.

### First-run setup

1. Open <http://localhost:8080> and issue a one-time, email-bound admin setup
   code from a trusted terminal:

   ```bash
   docker compose exec web node prisma/issue-admin-setup.mjs admin@example.com
   ```

2. Sign up using that email and setup code (valid for 15 minutes, single use).
   Accounts created without a code are plain users.
3. Upload documents via the account menu → **Documents** (or **Admin →
   Documents**), or call the API with a personal API key (`sk-ldk-…`):

   ```bash
   KEY=sk-ldk-...
   curl -H "Authorization: Bearer $KEY" -F "file=@handbook.pdf" \
     http://localhost:8080/api/rag/ingest/pdf
   ```

> [!TIP]
> Everything binds to `127.0.0.1:8080` by default. See
> [docs/usage.md](docs/usage.md) to invite a team on your network and
> [docs/setup.md](docs/setup.md) for a step-by-step walkthrough.

## A quick tour

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/home.jpg" alt="The start screen with suggested prompts">
      <p align="center"><b>Start anywhere.</b> Suggested prompts, slash modes, or just type.</p>
    </td>
    <td width="50%">
      <img src="docs/images/command-palette.jpg" alt="The command palette searching every chat">
      <p align="center"><b>Find anything.</b> <kbd>⌘K</kbd> searches every chat, title, and message.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/api-keys.jpg" alt="The API keys dialog listing two keys by name and prefix">
      <p align="center"><b>Keys for your tools.</b> Personal API keys, shown once and revocable.</p>
    </td>
    <td width="50%">
      <img src="docs/images/sign-in.jpg" alt="The sign-in page with single sign-on and email/password form">
      <p align="center"><b>Sign in your way.</b> Email and password, GitHub, Google, or any OpenID Connect provider.</p>
    </td>
  </tr>
</table>

### Admin console

Admins manage the instance from `/admin`, separate from the chat UI.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/admin-overview.jpg" alt="Admin overview with usage totals, chart, and service status">
      <p align="center"><b>Overview.</b> Usage at a glance, activity charts, and service health.</p>
    </td>
    <td width="50%">
      <img src="docs/images/admin-users.jpg" alt="Users page with search, role filter, and sign-in methods">
      <p align="center"><b>People and roles.</b> Search, filter, and assign roles; one admin is always kept.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/admin-documents.jpg" alt="Documents page with indexed chunks, drop zone, and index controls">
      <p align="center"><b>Documents.</b> Upload files, inspect chunks, monitor ingestion, and manage the index.</p>
    </td>
    <td width="50%">
      <img src="docs/images/admin-health.jpg" alt="Health and settings page with service cards, config, and models">
      <p align="center"><b>Health and settings.</b> Per-service status, active configuration, plugins, and models.</p>
    </td>
  </tr>
</table>

## Features

### Chat and workspace
- **Streaming answers** with a stop button and partial-answer persistence if
  generation is stopped or interrupted.
- **Model picker in the composer**, system instructions dialog, slash modes,
  markdown export, and live backend status.
- **Edit and regenerate** with version paging (`‹ 2/3 ›`).
- **Organised history** grouped by date, with folders, pinning, collapsible
  icon rail, and <kbd>⌘K</kbd> search.
- **Sharing** via revocable read-only links.
- **Accessible UI** with light, dark, and system themes, full keyboard
  navigation, and reduced-motion support.

### Knowledge and retrieval
- **Multiple loaders and chunkers:** PDF (`loader_pdf`), Word (`loader_docx`),
  text and Markdown (`loader_text`), fixed-window (`chunker_fixed`), and
  recursive (`chunker_recursive`) chunking.
- **Per-user workspaces & chunk inspection:** selectable chunkers, chunk
  preview, and SSE ingestion progress.
- **Local or cloud models:** Ollama by default, plus optional `openai/…`,
  `gemini/…`, and `anthropic/…` models via [LiteLLM](https://github.com/BerriAI/litellm)
  when `SOVEREIGN_MODE=false`.
- **Hybrid search (v3 stack):** Postgres 16 + pgvector cosine similarity fused
  with full-text search via Reciprocal Rank Fusion, scoped by workspace in SQL.
- **Answer caching** in Redis (v1 stack), invalidated whenever documents change.

### Security, identity, and governance
- **Every API call is authenticated.** Browser sessions use Auth.js; scripts and
  agents use hashed API keys (`sk-ldk-…` or workspace-scoped keys in v3).
- **Short-lived RS256 access tokens** published at `/.well-known/jwks.json` and
  verified independently by each Python service.
- **Admin-managed SSO** for GitHub, Google, and OIDC providers (with presets
  for Entra ID, Okta, GitLab, and Auth0), encrypted client secrets at rest, and
  no dangerous automatic email linking.
- **Sovereign mode and egress isolation:** `model-gateway` refuses cloud and
  `-cloud` models when `SOVEREIGN_MODE=true`; `compose.lite.yml` and
  `deploy/compose.yml` isolate all backend containers on an `internal: true`
  network.
- **Rate limiting, CSP, and append-only audit log:** bounded uploads, runtime
  rate-limit controls, strict Content-Security-Policy, and startup checks that
  reject missing or placeholder `AUTH_SECRET` values.
- **Offline-signed plugin marketplace:** inspect permissions, verify signatures
  (`ed25519` / `cosign`), and enable or configure plugins from `/admin`.

### Operations and supply chain
- **Single port (`127.0.0.1:8080`)** with Nginx failover across `rag-service`
  replicas and an honest startup fallback page.
- **Multi-arch images (`linux/amd64`, `linux/arm64`)** published with semver
  tags, size budgets, Trivy `HIGH`/`CRITICAL` gating, Syft SPDX SBOMs, keyless
  cosign signatures, and GitHub build-provenance attestations.
- **Backup, restore, and retention:** `make backup`, `make restore`,
  `make restore-check`, encrypted v3 backup/restore scripts, container log
  rotation, and opt-in retention for chats, share links, and API keys.
- **Telemetry kill list & opt-in observability:** third-party telemetry is
  disabled by default; enable the optional OpenTelemetry, Prometheus, Tempo,
  Loki, and Grafana profile as described in
  [docs/v3/OBSERVABILITY.md](docs/v3/OBSERVABILITY.md).

## Use it from code

The `/v1` API speaks the OpenAI protocol, so existing clients work by changing
`base_url` and `api_key`.

**Python (OpenAI SDK)**

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="sk-ldk-...")
reply = client.chat.completions.create(
    model="llama3.1",
    messages=[{"role": "user", "content": "When does BLUEFIN-42 ship?"}],
)
print(reply.choices[0].message.content)
```

**LangChain**

```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(base_url="http://localhost:8080/v1", api_key="sk-ldk-...", model="llama3.1")
print(llm.invoke("Summarise the onboarding handbook").content)
```

**curl, with streaming**

```bash
curl -N http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"llama3.1","stream":true,"messages":[{"role":"user","content":"Hello"}]}'
```

**MCP (Claude Desktop and other agents):** add [`mcp.json`](mcp.json) to your
client with `LDK_API_KEY` set to an API key. It exposes `ask_llm_dev_kit` and
`list_models`.

<details>
<summary><b>All v1 endpoints</b></summary>

All paths go through the gateway at `http://localhost:8080`. Everything except
the health checks needs `Authorization: Bearer <api key>`.

| Method and path | Role | What it does |
| --- | --- | --- |
| `GET /api/health` | none | Web liveness and database readiness (`200` when ready, `503` otherwise) |
| `GET /api/rag/health`, `GET /api/llm/health` | none | Service liveness; `llm-service` also reports whether Ollama is ready |
| `GET /v1/models` | viewer | Models, in OpenAI format |
| `POST /v1/chat/completions` | viewer | Grounded chat, streaming or not, in OpenAI format |
| `POST /api/rag/chat` | viewer | Grounded chat with its sources |
| `POST /api/rag/chat/stream` | viewer | The same, streamed as NDJSON (`meta`, `delta`, `done`) |
| `GET /api/llm/models` | viewer | Local and configured cloud models |
| `POST /api/llm/generate`, `POST /api/llm/generate/stream` | viewer | Generate from a prompt (`temperature` 0–2, `max_tokens` 1–4096) |
| `POST /api/rag/ingest/pdf` | user | Add a PDF (multipart field `file`, up to 64 MB, 2,000 pages, 4M chars) |
| `GET /api/rag/documents/stats`, `POST /api/rag/documents/clear` | admin | Count or clear the index |
| `GET /api/rag/cache/stats`, `POST /api/rag/cache/clear` | admin | Inspect or clear cached answers |

Errors share one shape: `{"error": {"code": "...", "message": "..."}}`. Every
response includes `X-Request-ID`.

</details>

## How it works

Two Compose stacks live in this repository while v1 and v3 coexist:

| Layer | v1 default (`docker-compose.yml` / `deploy/compose.standalone.yml`) | v3 secure core (`compose.lite.yml` / `deploy/compose.yml`) |
| --- | --- | --- |
| Gateway | `nginx` on `:8080` | `edge` (non-root Nginx) on `:8080` |
| Web & identity | `web` (Next.js 16, Auth.js, SQLite) | `web` (Next.js 16, Auth.js, Postgres `app` schema) |
| Chat, auth & RAG | `rag-service` ×2 + Redis + Chroma | `core-api` (Postgres + pgvector hybrid search) |
| Ingestion | Synchronous HTTP in `rag-service` | `ingest-worker` (`FOR UPDATE SKIP LOCKED` queue) |
| Model access | `llm-service` | `model-gateway` (sole model caller, DB audit) |
| Storage | SQLite + ChromaDB + Redis | Postgres 16 + pgvector (`app` + `core` schemas) |
| Network isolation | Default bridge network | `internal: true` (`compose.cloud.yml` opts in to egress) |

![Architecture of the v1 stack](docs/images/architecture-v1.png)

![Architecture of the v3 stack](docs/images/architecture-v3.png)

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for request flows, role
isolation, and image build details.

## Configuration

Settings live in `.env`; [`.env.example`](.env.example) documents every one.
Key settings:

| Setting | Default | Purpose |
| --- | --- | --- |
| `AUTH_SECRET` | none, required | Signs sessions and encrypts signing keys (`openssl rand -base64 32`) |
| `WEB_PUBLIC_URL` | `http://localhost:8080` | Public URL users visit |
| `GATEWAY_BIND` | `127.0.0.1` | Set `0.0.0.0` to expose on your LAN |
| `LDK_REGISTRY` | `docker.io/sameeralam3127` | Registry for `deploy/compose.standalone.yml` and `deploy/compose.yml` |
| `LDK_IMAGE_TAG` | `latest` | Image tag (e.g. `1.4.0`) for published Compose files |
| `ALLOW_REGISTRATION` | `true` | Set `false` once the admin exists |
| `AUTH_SECRET_PREVIOUS` | unset | Previous secret during `AUTH_SECRET` rotation |
| `AUTH_SSO_CREATE_USERS` | `false` | Allow first SSO sign-in to create accounts when registration is closed |
| `RETENTION_CHAT_DAYS`, `SHARE_LINK_TTL_DAYS`, `API_KEY_MAX_AGE_DAYS` | unset (forever) | Opt-in retention policies in days |
| `LOG_MAX_SIZE`, `LOG_MAX_FILE` | `10m`, `3` | Container log rotation limits |
| `DEFAULT_CHAT_MODEL` | `llama3.1` | Default Ollama chat model |
| `SOVEREIGN_MODE` | `true` | Refuse cloud providers and `-cloud` models |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` | unset | Cloud keys (used only with `SOVEREIGN_MODE=false`) |
| `ALLOW_REQUEST_API_KEYS` | `false` | Allow per-request cloud keys (only with `SOVEREIGN_MODE=false`) |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AUTH_KEYCLOAK_*`, `AUTH_OIDC_*` | unset | Environment-based SSO and external API token verification |

Want Ollama inside Docker instead of on the host? Run
`docker compose --profile ollama up -d` and set
`OLLAMA_HOST=http://ollama:11434`.

## Extend it with plugins

Model providers, embedders, vector stores, document loaders, chunkers, auth,
and MCP tools are plugins behind typed interfaces in `ldk_core.ports`:

```toml
[project.entry-points."llm_dev_kit.plugins"]
"llm.my-host" = "my_plugin:plugin"     # <kind>.<name>
```

Each interface ships a contract test suite in `ldk_core.testing.contracts`.
See [docs/v2/PLUGIN_GUIDE.md](docs/v2/PLUGIN_GUIDE.md) for packaging,
manifests, offline signing, and installation through the admin marketplace.

## Development

**Python services**

```bash
python3.12 -m venv .venv && source .venv/bin/activate
make install                              # hash-locked deps, then ldk_core and plugins
ruff check services tests && ruff format --check services tests
mypy
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest
```

**Web app** (Node 22.12+)

```bash
cd web && npm install
cp .env.example .env                      # set AUTH_SECRET
npm run typecheck && npm run lint && npm test && npm run build
npm run dev                               # http://localhost:3000
```

**Hot reload in Docker:** `docker compose -f docker-compose.yml -f compose.dev.yml up --build`.

### Verification and CI

| Command | Runs |
| --- | --- |
| `make check` | ruff, ESLint, mypy, tsc, and Python + web tests |
| `make e2e` / `make smoke` | Full-stack startup and smoke checks |
| `make gateway-check` / `make replica-check` | Gateway outage honesty and `rag-service` failover checks |
| `make backup` / `make restore` / `make restore-check` | Backup, restore, and restore verification (see [docs/backup.md](docs/backup.md)) |
| `make lock` / `make lock-check` / `make audit-deps` | Python hash locks and `pip-audit` |

CI runs `python`, `dependency-audit`, `web`, `images` (all 10 images with size
budgets, Trivy `HIGH`/`CRITICAL` gating, Syft SPDX SBOMs, and startup checks),
`stack`, `lite-stack`, `helm`, and `kind-smoke` before `.github/workflows/publish.yml`
pushes any multi-arch image.

### Releases and supply chain

Versions follow [Semantic Versioning](https://semver.org), driven by
Conventional Commits via [release-please](https://github.com/googleapis/release-please):
`fix:` bumps patch, `feat:` bumps minor, and `feat!:` / `BREAKING CHANGE:`
bumps major. Every release pushes multi-arch images (`linux/amd64`,
`linux/arm64`) to `docker.io/sameeralam3127/llm-dev-kit-<service>` (and
deprecated `ghcr.io/sameeralam3127/llm-dev-kit-<service>` for one release),
tagged with `X.Y.Z`, `X.Y`, `X`, `latest` (on `main`), and the short commit SHA.

> [!NOTE]
> First-party Python package names (`ldk-core`, `devkit-common`, and
> `ldk-plugin-*`) are not published on PyPI. Images and CI install them from
> local source paths with hash-locked third-party requirements to prevent
> dependency confusion.

To verify a published image:

```bash
IMAGE=docker.io/sameeralam3127/llm-dev-kit-rag-service:latest

cosign verify "$IMAGE" \
  --certificate-identity-regexp '^https://github.com/sameeralam3127/llm-dev-kit/\.github/workflows/publish\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

gh attestation verify "oci://$IMAGE" --repo sameeralam3127/llm-dev-kit

docker buildx imagetools inspect "$IMAGE" --format '{{ json (index .SBOM "linux/amd64").SPDX }}'
docker buildx imagetools inspect "$IMAGE" --format '{{ json (index .SBOM "linux/arm64").SPDX }}'
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) for
setup and checks, [CODE_OF_CONDUCT.md](.github/CODE_OF_CONDUCT.md) for
community expectations, and [SECURITY.md](.github/SECURITY.md) to report a
vulnerability privately.

## Documentation

| Guide | What it covers |
| --- | --- |
| [docs/setup.md](docs/setup.md) | Step-by-step installation and troubleshooting |
| [docs/deploy/kubernetes.md](docs/deploy/kubernetes.md) | Kubernetes deployment with Helm, secrets, NetworkPolicies, and scaling |
| [docs/usage.md](docs/usage.md) | Documents, chat, sharing, and team usage |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | v1 and v3 architecture, data flows, and published images |
| [docs/PRIVACY.md](docs/PRIVACY.md) | Sovereign mode, telemetry kill list, and data inventory |
| [docs/backup.md](docs/backup.md) | Backups, restores, and verification |
| [docs/v2/MIGRATION.md](docs/v2/MIGRATION.md) | Auth migration, v3 SQLite-to-Postgres migration, and Docker Hub transition |
| [docs/v2/PLUGIN_GUIDE.md](docs/v2/PLUGIN_GUIDE.md) | Writing, signing, and installing plugins |
| [docs/v3/OBSERVABILITY.md](docs/v3/OBSERVABILITY.md) | Optional OpenTelemetry, Prometheus, Tempo, Loki, and Grafana stack |
| [docs/concepts/rag.md](docs/concepts/rag.md) | How the RAG pipeline processes files and questions |
| [docs/adr/](docs/adr/) | Architecture Decision Records |
| [.github/CHANGELOG.md](.github/CHANGELOG.md) | Release history |
| [web/README.md](web/README.md) | Working on the Next.js web app |

## License

[MIT](LICENSE) © 2025 Sameer Alam
