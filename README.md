<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/public/brand/logo-mark-white.svg">
  <img src="web/public/brand/logo-mark.svg" alt="" width="72" height="72">
</picture>

# LLM Dev Kit

**A private, local-first AI workspace, built security-first, to learn the whole AI stack piece by piece.**

Ask questions in plain language and get answers grounded in your own PDFs,
from models that run on your machine. Bring in your team with accounts, roles
and single sign-on. Connect your scripts, notebooks and agents through an
OpenAI-compatible API and MCP.

[![License: MIT](https://img.shields.io/badge/License-MIT-2563eb.svg)](LICENSE)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-local%20models-black)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![OpenAI compatible](https://img.shields.io/badge/API-OpenAI%20compatible-412991)
<br>
[![GitHub stars](https://img.shields.io/github/stars/sameeralam3127/llm-dev-kit?style=flat&logo=github)](https://github.com/sameeralam3127/llm-dev-kit/stargazers)
[![Open issues](https://img.shields.io/github/issues/sameeralam3127/llm-dev-kit)](https://github.com/sameeralam3127/llm-dev-kit/issues)
[![Good first issues](https://img.shields.io/github/issues/sameeralam3127/llm-dev-kit/good%20first%20issue?label=good%20first%20issues&color=7057ff)](https://github.com/sameeralam3127/llm-dev-kit/labels/good%20first%20issue)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-16a34a.svg)](.github/CONTRIBUTING.md)
[![Last commit](https://img.shields.io/github/last-commit/sameeralam3127/llm-dev-kit)](https://github.com/sameeralam3127/llm-dev-kit/commits/main)

[Quick start](#quick-start) · [Tour](#a-quick-tour) · [Contribute](#contributing--learn-with-us) · [The AI stack](#the-ai-stack-piece-by-piece) · [Features](#features) · [Use it from code](#use-it-from-code) · [Architecture](#how-it-works) · [Docs](#documentation)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.jpg">
  <img src="docs/images/chat.jpg" alt="LLM Dev Kit answering a question from an indexed PDF, with the chat history in the sidebar" width="100%">
</picture>

</div>

---

## Why this exists

I'm building LLM Dev Kit to learn every layer of a real AI system, one piece at
a time, in public: local inference, embeddings, chunking, vector search,
retrieval-augmented generation, an API, MCP, authentication and operations.
Each piece is built the way production software should be: services that
check every caller, typed interfaces with contract tests, and releases that
only ship after the whole stack passes CI.

It is not trying to replace the chat tools you already know. It is a working
system you can read end to end, and a place to learn how the parts of an AI
stack fit together. If that is what you want too, come and build it with me.

— Sameer Alam

## Why LLM Dev Kit

- **Private by default.** Chat and embeddings run on [Ollama](https://ollama.com)
  on your own machine. Nothing leaves it unless you choose a cloud model.
- **Answers you can check.** Upload PDFs and every answer is grounded in the
  passages it retrieves from them. The model is told to answer only from those
  passages, and to say so when they do not cover the question.
- **Ready for a team.** Accounts, roles (admin, user, viewer), personal API
  keys, single sign-on with GitHub, Google or any OpenID Connect provider, and
  an admin console for people, keys, documents, sign-in and service health.
- **Open at every seam.** An OpenAI-compatible `/v1` API works with any OpenAI
  SDK and with LangChain. An MCP server plugs into Claude Desktop and other
  agents. Model providers, the vector store, loaders and chunkers are plugins
  you can swap.

## How it's different

- **MIT licensed and fully rebrandable.** Use it, change it and ship it under
  your own name. There is no paid tier and nothing is held back.
- **Security is part of the design.** Services verify a short-lived signed
  token on every call instead of trusting the gateway. API keys are stored as
  hashes and shown once. Only the gateway is published, on `127.0.0.1` by
  default, and the first admin needs a one-time setup code.
- **Grounded answers you can inspect.** `/api/rag/chat` returns the passages
  an answer was built from, so you can check it, and cached answers are
  dropped whenever the documents change.
- **Swappable at every layer.** Model providers, embedders, the vector store,
  loaders, chunkers, authentication and MCP tools are plugins behind typed
  interfaces, and every interface ships a contract test suite.

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2 and
[Ollama](https://ollama.com/download) running on the host.

### Single-file install (no clone, no build)

Download one file and pull the published multi-arch images (`linux/amd64` and
`linux/arm64`) from Docker Hub:

```bash
curl -fsSL https://raw.githubusercontent.com/sameeralam3127/llm-dev-kit/main/deploy/compose.standalone.yml -o compose.yml
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
docker compose pull && docker compose up -d --wait
```

Pull a specific release or registry with `LDK_IMAGE_TAG` (e.g. `1.4.0`) and
`LDK_REGISTRY` (defaults to `docker.io/sameeralam3127`; `ghcr.io/sameeralam3127`
remains published for one release with a deprecation notice). See
[`docs/v2/MIGRATION.md`](docs/v2/MIGRATION.md) for registry migration notes.

### One command (from source)

```bash
git clone https://github.com/sameeralam3127/llm-dev-kit.git
cd llm-dev-kit
make quickstart        # or: QUICKSTART_PULL=1 make quickstart, to pull missing models
```

It checks Docker, Ollama and the two models, and names the fix for anything
missing. It writes `.env` with a generated `AUTH_SECRET` if you have none (an
existing `.env` is left alone), and starts the stack. Then it uploads a
one-page sample PDF ([`samples/quickstart.pdf`](samples/quickstart.pdf)) as a
throwaway account and asks a question only that PDF answers. It prints the
answer with its sources and how long each step took. Run it on a new instance:
it leaves that account and the sample in it.

**Measured time to first cited answer: 27 seconds** with the models already
pulled and the images built before, on an Apple M4 with 16 GB, macOS 27,
Docker 29.9 and Ollama 0.40, on 2026-12-04. That broke down as 16 s to start
the stack, 2 s to index the PDF and 8 s to answer, including loading llama3.1
into memory. Run again on the same stack, it took 8 s. A first run also builds
the images (a few minutes) and, if the models are missing, downloads about 5 GB.
That download depends on your connection and is timed separately when the
script pulls.

### Step by step

**1. Pull the models** (once, about 5 GB):

```bash
ollama pull llama3.1
ollama pull nomic-embed-text
```

**2. Configure and start the stack:**

```bash
git clone https://github.com/sameeralam3127/llm-dev-kit.git
cd llm-dev-kit

cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env

docker compose up --build
```

**3. Open <http://localhost:8080> and create the admin account.** Once the web
app is ready, run this from a trusted interactive terminal with the email you
will use to sign up.

```bash
docker compose exec web node prisma/issue-admin-setup.mjs admin@example.com
```

Enter the code in the **Setup code** field with that email. It expires after 15
minutes and can be used once. Running the command again replaces the pending
code. Accounts created without a code are plain users.

**4. Add a document and ask about it.** As the admin, open the account menu
(bottom left) → **Admin** → **Documents** and drop a PDF onto the page. From a
script, create an API key under account menu → **API keys**, then:

```bash
KEY=sk-ldk-...   # the key you just created
curl -H "Authorization: Bearer $KEY" -F "file=@handbook.pdf" \
  http://localhost:8080/api/rag/ingest/pdf
# {"chunks":12}
```

Ask a question about the document in the chat. The answer comes from the
handbook, generated by llama3.1 on your machine.

> [!TIP]
> Everything listens on `127.0.0.1:8080` only, so nothing is exposed until you
> decide. [docs/usage.md](docs/usage.md) covers inviting a team on your
> network, and [docs/setup.md](docs/setup.md) walks through every step in more
> detail.

## A quick tour

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/home.jpg" alt="The start screen with suggested prompts">
      <p align="center"><b>Start anywhere.</b> Suggested prompts, or just type.</p>
    </td>
    <td width="50%">
      <img src="docs/images/command-palette.jpg" alt="The command palette searching every chat for the word ship">
      <p align="center"><b>Find anything.</b> <kbd>⌘K</kbd> searches every chat, titles and messages.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/api-keys.jpg" alt="The API keys dialog listing two keys by name and prefix">
      <p align="center"><b>Keys for your tools.</b> Personal API keys, shown once and revocable.</p>
    </td>
    <td width="50%">
      <img src="docs/images/sign-in.jpg" alt="The sign-in page with a single sign-on button above the email and password form">
      <p align="center"><b>Sign in your way.</b> Email and password, GitHub, Google, or your own OpenID Connect provider.</p>
    </td>
  </tr>
</table>

### The admin console

Admins get a console of their own at `/admin`, separate from the chat.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/admin-overview.jpg" alt="The admin overview with totals for users, chats, messages, API keys and indexed chunks, a questions-per-day chart and a status list for each service">
      <p align="center"><b>Overview.</b> Usage at a glance, questions per day, and every service's status.</p>
    </td>
    <td width="50%">
      <img src="docs/images/admin-users.jpg" alt="The users page with search, a role filter, and each person's sign-in method, role, chats and API keys">
      <p align="center"><b>People and roles.</b> Search, filter and change roles; one admin is always kept.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/admin-documents.jpg" alt="The documents page with indexed chunks, cached answers, a drop zone for PDFs and a danger zone">
      <p align="center"><b>Documents.</b> Drop in PDFs, watch the index, clear the cache or the index.</p>
    </td>
    <td width="50%">
      <img src="docs/images/admin-health.jpg" alt="The health and settings page with a card per service, the instance's configuration and its models">
      <p align="center"><b>Health and settings.</b> Each service, the configuration from <code>.env</code>, and the models on offer.</p>
    </td>
  </tr>
</table>

## Contributing — learn with us

LLM Dev Kit is built in the open, and help of every size is welcome:

- **New to AI engineering?** You are exactly who this is for. Issues labelled
  [`good first issue`](https://github.com/sameeralam3127/llm-dev-kit/labels/good%20first%20issue)
  are small and self-contained, and say which files to read and how you know
  you are done.
- **Want to learn one concept well?** Issues labelled
  [`learning opportunity`](https://github.com/sameeralam3127/llm-dev-kit/labels/learning%20opportunity)
  each teach a specific idea, such as a new document loader or retrieval
  evaluation.
- **Most wanted:** tests, documentation, new loaders and plugins, and the
  planned rows in the table below.

Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) to set up, run the checks and
open a pull request, and comment on an issue to have it assigned to you.
Found a security problem? Please report it privately, as the
[security policy](.github/SECURITY.md) describes, not in a public issue.
Everyone taking part follows the [code of conduct](.github/CODE_OF_CONDUCT.md).

## The AI stack, piece by piece

Each layer of the system, where it lives, and how far along it is.
✅ built · 🚧 in progress (on the `v3` branch) · 🧭 planned

| Layer | Where it lives | Status |
| --- | --- | :---: |
| Local inference | Ollama, through [`services/plugins/ollama`](services/plugins/ollama) | ✅ |
| Model routing | [`services/llm_service`](services/llm_service): local models, plus cloud models through LiteLLM | ✅ |
| Embeddings | [`services/plugins/ollama`](services/plugins/ollama) (`nomic-embed-text` by default) | ✅ |
| Document loading | [`services/plugins/loader_pdf`](services/plugins/loader_pdf): PDF text, with page, text and time limits; [`services/plugins/loader_docx`](services/plugins/loader_docx): Word paragraphs with a character limit | ✅ |
| Chunking | [`services/plugins/chunker_fixed`](services/plugins/chunker_fixed): overlapping fixed-size windows (the default); [`services/plugins/chunker_recursive`](services/plugins/chunker_recursive): splits on paragraphs, then sentences, then words | ✅ |
| Vector store | [`services/plugins/chroma`](services/plugins/chroma) | ✅ |
| Retrieval-augmented generation | [`services/rag_service`](services/rag_service): retrieve, build a grounded prompt, answer with sources | ✅ |
| Answer caching | [`services/rag_service`](services/rag_service): Redis, dropped whenever the documents change | ✅ |
| OpenAI-compatible API | `/v1` in [`services/rag_service`](services/rag_service) | ✅ |
| MCP | [`services/mcp_service`](services/mcp_service), with tools in [`services/plugins/tools`](services/plugins/tools) | ✅ |
| Authentication and roles | [`web/src/server/identity`](web/src/server/identity) issues tokens; [`services/plugins/auth`](services/plugins/auth) verifies them | ✅ |
| Observability | [`services/core`](services/core) (`ldk_core.observability`): structured logs and one request id across services | ✅ |
| Postgres and pgvector, workspaces | [`services/core_api`](services/core_api) | 🚧 |
| Hybrid search (vector and full text, fused) | [`services/core_api`](services/core_api) | 🚧 |
| Background ingestion queue | [`services/ingest_worker`](services/ingest_worker) | 🚧 |
| Model gateway and sovereign mode | [`services/model_gateway`](services/model_gateway): the only path to a model, with an audit trail | 🚧 |
| Reranking | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/158) |
| Evaluation of retrieval and citations | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/80) |
| LLM tracing and usage | OpenTelemetry traces and metrics, and an admin page of usage, requests and 👍/👎 feedback | 🚧 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/16) |
| Guardrails and prompt-injection defence | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/49) |
| Secure MCP tool permissions | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/103) |
| Layout-aware parsing and OCR | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/69) |
| Alternative serving (vLLM, llama.cpp) | — | 🧭 [issue](https://github.com/sameeralam3127/llm-dev-kit/issues/67) |
| Structured output | — | 🧭 |
| Agents | — | 🧭 |
| Fine-tuning | — | 🧭 |

## Features

### Chat

- **Streaming answers** with a stop button. A partial answer is saved even if
  you stop it or the model host fails mid-sentence.
- **Edit and regenerate.** Editing a message rewinds the conversation to that
  point. Earlier answers stay one click away through `‹ 2/3 ›`.
- **Organised history.** Chats grouped by date, folders, pinning, and a sidebar
  that collapses to an icon rail.
- **Keyboard first.** <kbd>⌘K</kbd> palette, <kbd>⇧⌘O</kbd> new chat,
  <kbd>⌘B</kbd> sidebar.
- **Readable output.** GitHub-flavoured Markdown, syntax highlighting loaded on
  demand, per-block copy.
- **Sharing.** Publish a chat as a read-only link and revoke it at any time.
- **Accessible.** Light, dark and system themes with WCAG AA contrast, full
  keyboard support, and motion that stops when your system asks for reduced
  motion.

### Knowledge

- **Retrieval-augmented answers** over your PDFs: text is chunked, embedded
  locally with `nomic-embed-text` and stored in ChromaDB.
- **Any model.** Local Ollama models by default. Add a key in `.env` and
  `openai/…`, `gemini/…` and `anthropic/…` models appear in the model picker,
  through [LiteLLM](https://github.com/BerriAI/litellm).
- **Cached answers.** Repeated questions to `/api/rag/chat` come back from Redis
  instantly.

### Identity and access

- **Every API call is authenticated.** The browser uses its session; scripts
  and agents use personal API keys (`sk-ldk-…`, stored hashed, shown once).
- **Roles:** `viewer` chats, `user` also adds documents, `admin` also manages
  people, keys and documents.
- **Admin console** at `/admin`, separate from the chat: an overview with usage
  and service status, users and roles, every API key with revoke, document
  upload and index controls, sign-in providers, and health with the
  instance's configuration.
- **Single sign-on:** GitHub, Google and any number of OpenID Connect
  providers, set up under **Admin → Sign-in providers** without a restart, or
  from `.env`. Client secrets are encrypted at rest and never sent back to the
  browser, and issuers must use HTTPS outside a private network. Bring your
  own identity provider, such as Keycloak; Microsoft Entra ID, Okta, GitLab
  and Auth0 have presets that need only a tenant ID, domain or URL.
- **No account takeover by email.** An external sign-in whose email already has
  an account is refused, not silently linked.
- **Short-lived credentials.** The services verify 5-minute signed tokens
  themselves, so the gateway is never trusted blindly.
- **Safe first run.** An operator issues a one-time, email-bound setup code from a
  trusted interactive terminal. The first administrator uses it during sign-up.
- **Hardened by default.** Password sign-in and API key checks are rate
  limited, pages carry a strict Content-Security-Policy, uploads have page,
  text and time limits, and model options are bounded for every caller.
- **No example secrets in production.** web refuses to start when
  `AUTH_SECRET` is missing, too short, or a placeholder copied from the docs.

### Operations

- **One command, one port.** `docker compose up` starts everything behind an
  Nginx gateway on `127.0.0.1:8080`; no other port is published.
- **Scales out.** rag-service runs two replicas by default; add more with
  `--scale` and the gateway picks them up without a restart.
- **One command to a first answer.** `make quickstart` checks your setup,
  starts the stack, indexes a sample PDF and times a cited answer.
- **Observable.** Structured JSON logs, one request id that follows a call
  across every service, and one error format everywhere.
- **Fails over.** When a rag-service replica dies, the gateway moves its
  traffic to another within seconds; CI kills one to prove it.
- **Backups you can trust.** `make backup` and `make restore`, and CI restores
  a backup into a second stack and compares the two.
- **Safe upgrades.** Schema changes ship as committed Prisma migrations, applied
  once before web starts.
- **Bounded growth.** Container logs rotate, and opt-in retention deletes old
  chats, expires share links and retires old API keys.
- **Verifiable supply chain.** Hash-locked Python installs, and signed images
  with SBOMs and build provenance.
- **Gated, versioned releases.** CI lints, type-checks, tests, starts every
  image and smoke-tests the whole stack before anything is published. Versions
  and the changelog come from Conventional Commits.

## Use it from code

The `/v1` API speaks the OpenAI protocol, so existing clients work by changing
two settings. Every answer is grounded in your documents.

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

**MCP (Claude Desktop and other agents).** Add [`mcp.json`](mcp.json) to your
client with `LDK_API_KEY` set to an API key. It provides `ask_llm_dev_kit` and
`list_models`.

<details>
<summary><b>All endpoints</b></summary>

All paths go through the gateway at `http://localhost:8080`. Everything except
the health checks needs `Authorization: Bearer <api key>`.

| Method and path | Role | What it does |
| --- | --- | --- |
| `GET /api/health` | none | Web liveness and database readiness (`200` when ready, `503` otherwise) |
| `GET /api/rag/health`, `GET /api/llm/health` | none | Service liveness; llm-service also reports whether Ollama is ready |
| `GET /v1/models` | viewer | Models, in OpenAI format |
| `POST /v1/chat/completions` | viewer | Grounded chat, streaming or not, in OpenAI format |
| `POST /api/rag/chat` | viewer | Grounded chat with its sources; `"api_key"` in the body uses your own cloud key for that call, when an admin allows it (`ALLOW_REQUEST_API_KEYS`) |
| `POST /api/rag/chat/stream` | viewer | The same, streamed as NDJSON (`meta`, `delta`, `done`) |
| `GET /api/llm/models` | viewer | Local and configured cloud models |
| `POST /api/llm/generate`, `POST /api/llm/generate/stream` | viewer | Generate from a prompt; the only tunables are `temperature` (0 to 2) and `max_tokens` (1 to 4096) |
| `POST /api/rag/ingest/pdf` | user | Add a PDF (multipart field `file`, up to 64 MB, 2,000 pages and 4 million characters of text) |
| `GET /api/rag/documents/stats`, `POST /api/rag/documents/clear` | admin | Count or clear the index |
| `GET /api/rag/cache/stats`, `POST /api/rag/cache/clear` | admin | Inspect or clear cached answers |

Errors share one shape, `{"error": {"code": "...", "message": "..."}}`, with
the status implied by the code: `invalid_request` 400, `unauthorized` 401,
`forbidden` 403, `not_found` 404, `conflict` 409, `rate_limited` 429,
`internal` 500, `upstream_error` 502, `upstream_unavailable` 503, `timeout`
504. Every response carries an `X-Request-ID`; send your own to find a call in
the logs.

</details>

## How it works

![Architecture of the current stack (v1.0.0): the browser, SDKs and MCP agents reach an Nginx gateway, which routes to web, rag-service and llm-service, backed by SQLite, ChromaDB, Redis and Ollama](docs/images/architecture-v1.png)

<details>
<summary>Text version of this diagram</summary>

```mermaid
flowchart LR
  B[Browser] --> GW
  S[Scripts and SDKs] -->|API key| GW
  A[MCP agents] --> MCP[mcp-service]
  GW[Nginx gateway<br/>127.0.0.1:8080] --> WEB[web<br/>Next.js app and identity]
  GW -->|/v1, /api/rag| RAG[rag-service ×2<br/>retrieval and chat]
  GW -->|/api/llm| LLM[llm-service<br/>model routing]
  WEB -->|user's token| RAG
  WEB --> SQ[(SQLite<br/>users, chats, keys, audit)]
  MCP -->|API key| RAG
  RAG -->|caller's token| LLM
  RAG -.->|verify tokens| WEB
  LLM -.->|verify tokens| WEB
  RAG --> CH[(ChromaDB)]
  RAG --> RD[(Redis)]
  LLM --> OL[Ollama on the host]
  LLM -.->|optional| CL[Cloud models]
```

</details>

| Service | What it does |
| --- | --- |
| `nginx` | The gateway and the only published port. Routes to the app and APIs and balances across rag-service replicas. |
| `web` | The Next.js chat app. It is also the identity service: it signs short-lived tokens and publishes their keys at `/.well-known/jwks.json`. Users, chats, API keys and the audit log live in its SQLite database. |
| `rag-service` | Retrieval, grounded chat, the `/v1` API, PDF ingestion and the answer cache. Two replicas by default. |
| `llm-service` | One interface to every model: Ollama locally, cloud providers through LiteLLM. |
| `mcp` | An MCP server over stdio for agents (profile `mcp`). |
| `redis`, `chroma` | Cache and vector store, reachable only inside the Compose network. |

The Python services never trust the gateway: each verifies the caller's token
itself. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the request flows and the Docker
build strategy.

### Where it is heading: v3

Version 2.0.0 (the "v3" plan, planned for February 2027) replaces the three
separate stores with Postgres, scopes every document to a workspace, and makes
one service the only path to a model. The services are built and tested in the
repository, but Compose does not start them yet.

![Target architecture for v3 (2.0.0): an edge proxy in front of web and core-api, Postgres with pgvector as the one system of record, model-gateway as the only path to Ollama or cloud models, and an ingest-worker](docs/images/architecture-v3.png)

<details>
<summary>Text version of this diagram</summary>

```mermaid
flowchart LR
  B[Browser] --> E[Edge proxy<br/>only published port]
  SDK[Scripts and SDKs<br/>workspace API key] --> E
  E --> W[web<br/>Next.js and identity]
  E --> C[core-api<br/>auth, workspaces, chat, retrieval]
  W -->|signed identity| C
  C --> PG[(Postgres 16 + pgvector)]
  C -->|model request| G[model-gateway]
  I[ingest-worker] -->|claim jobs| PG
  I -->|embeddings| G
  G -->|audit event| PG
  G --> O[Ollama]
  G -.->|refused in sovereign mode| CL[Cloud models]
```

</details>

| Change from today | Why |
| --- | --- |
| Postgres with pgvector replaces SQLite, Chroma and Redis | One system of record, and retrieval is filtered by workspace in SQL |
| `model-gateway` is the only caller of a model | Sovereign mode refuses cloud models before any prompt leaves the network, and every permitted call is audited |
| `ingest-worker` claims jobs from a Postgres queue | Large PDFs no longer block a web request |

The plan, its milestones and its decisions are in
[docs/v3/ROADMAP.md](docs/v3/ROADMAP.md).

## Configuration

Settings live in `.env`; [`.env.example`](.env.example) documents every one.
The ones you are most likely to change:

| Setting | Default | What it is for |
| --- | --- | --- |
| `AUTH_SECRET` | none, required | Signs sessions and encrypts the token signing keys. `openssl rand -base64 32` |
| `WEB_PUBLIC_URL` | `http://localhost:8080` | The address people type into their browser |
| `GATEWAY_BIND` | `127.0.0.1` | Set `0.0.0.0` to let other machines on your network in |
| `ALLOW_REGISTRATION` | `true` | Set `false` once the admin exists. Covers password sign-up and a first GitHub, Google or single sign-on sign-in |
| `AUTH_SECRET_PREVIOUS` | unset | Only while rotating `AUTH_SECRET`: the old value, so saved sign-in provider secrets are re-encrypted, not lost |
| `AUTH_SSO_CREATE_USERS` | `false` | With registration closed, still create an account on a first single sign-on sign-in. Applies to every OpenID Connect provider, so only use it with identity providers you control |
| `RETENTION_CHAT_DAYS` | unset (keep forever) | Delete chats nobody has touched for this many days, with their messages |
| `SHARE_LINK_TTL_DAYS` | unset (keep forever) | Shared links stop working this many days after they were published |
| `API_KEY_MAX_AGE_DAYS` | unset (keep forever) | API keys are refused this many days after they were created; the keys list shows the date |
| `LOG_MAX_SIZE`, `LOG_MAX_FILE` | `10m`, `3` | Container log rotation: each container keeps at most this many files of this size |
| `DEFAULT_CHAT_MODEL` | `llama3.1` | Any model you have pulled in Ollama |
| `SOVEREIGN_MODE` | `true` | No model call leaves the machine: cloud providers and Ollama's cloud models are refused. Set `false` to allow them |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` | unset | With `SOVEREIGN_MODE=false`, enable those providers' models for everyone |
| `ALLOW_REQUEST_API_KEYS` | `false` | With `SOVEREIGN_MODE=false`, let API callers send their own cloud key as `api_key` |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | unset | Google sign-in from `.env`. GitHub and other providers are set up under **Admin → Sign-in providers** |
| `AUTH_KEYCLOAK_*` | unset | Legacy single sign-on from `.env`; Admin → Sign-in providers is the usual way. See the SSO section of `.env.example` |
| `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ISSUERS` | unset | Also accept identity providers' own access tokens on the APIs: one issuer, or a JSON list of several, each with its own audience and roles claim. See `.env.example` |
| `MIGRATION_DATABASE_URL`, `DATABASE_URL` | unset | v3 services only, not in Compose yet. Migrations run as the role that owns the `core` schema (`MIGRATION_DATABASE_URL`). core-api, ingest-worker and model-gateway each connect as their own role (`ldk_core_api`, `ldk_ingest_worker`, `ldk_model_gateway`) that cannot alter the audit log, and refuse to start as the owner. To upgrade, migrate, give each role a login (`ALTER ROLE ldk_core_api LOGIN PASSWORD '…'`), then point each service's `DATABASE_URL` at it |

Want Ollama in Docker instead of on the host? Run
`docker compose --profile ollama up` and set
`OLLAMA_HOST=http://ollama:11434`. It runs on CPU only on macOS.

## Extend it with plugins

Model providers, embedders, the vector store, document loaders, chunkers,
authentication and MCP tools are plugins behind typed interfaces in
`ldk_core.ports`. A plugin is a small Python package with a manifest and an
entry point:

```toml
[project.entry-points."llm_dev_kit.plugins"]
"llm.my-host" = "my_plugin:plugin"     # <kind>.<name>
```

Each interface ships a contract test suite. Your plugin passes the same tests
as the built-in ones in [services/plugins/](services/plugins/):

```python
from ldk_core.testing.contracts import LLMProviderContract

class TestMyHost(LLMProviderContract):
    @pytest.fixture
    def provider(self):
        return MyHostProvider(...)

    @pytest.fixture
    def model(self):
        return "my-model"
```

Plugins run in-process with the service's permissions. Their manifests declare
what they do, but that is disclosure, not a sandbox.

## Development

**Python services**

```bash
python3.12 -m venv .venv && source .venv/bin/activate
make install                              # hash-locked deps, then ldk_core and every plugin, editable
ruff check services tests && ruff format --check services tests
mypy
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest
```

**Web app** (Node 22.12+)

```bash
cd web && npm install
cp .env.example .env                      # then set AUTH_SECRET
npm run typecheck && npm run lint && npm test && npm run build
npm run dev                               # http://localhost:3000
```

**Hot reload in Docker:** `docker compose -f docker-compose.yml -f compose.dev.yml up --build`.

### Testing

`make` runs the same checks as CI, from an activated virtualenv:

| Command | Runs |
| --- | --- |
| `make check` | Lint (ruff, ESLint), types (mypy, tsc), and every Python and web test |
| `make test-python` / `make test-web` | One side only. Postgres-backed tests need Docker running |
| `make e2e` | Starts the whole stack with `docker compose up --wait`, then smoke-tests it |
| `make smoke` | Smoke-tests a stack that is already running: health of every service, sign-in redirects, 401s on every API, security headers. Read-only, so it is safe against an instance you use |
| `make gateway-check` | Stops the web container briefly on a running stack and checks what the gateway answers: a real `502`, `503` or `504` on the web app's API routes, the starting page on page navigations. Restarts web when done, so not for an instance in use |
| `make backup` | Backs up a running stack into one dated archive in `backups/`: the web database, copied consistently while it runs, and the document index, with Chroma stopped for a few seconds. Never includes `.env`. See [docs/backup.md](docs/backup.md) |
| `make restore ARCHIVE=…` | Restores an archive into a fresh stack, and refuses to overwrite one that already has data |
| `make restore-check` | Backs up the running stack, restores the archive into a throwaway second stack, and checks that an account signs in and the user, chat and chunk counts match |
| `make lock` / `make lock-check` | Regenerates the Python hash locks after you change a `requirements*.txt` file, or checks they still match. Needs [uv](https://docs.astral.sh/uv/) |
| `make audit-deps` | Checks every Python lock for known vulnerabilities with pip-audit |
| `make replica-check` | Kills one `rag-service` replica on a running stack and checks the gateway fails over: requests reach both replicas, keep succeeding within seconds with one gone, and reach it again once it restarts. Starts it again when done, so not for an instance in use |

CI runs these jobs on every pull request and push, and again before images are
published from `main`:

| Job | Checks |
| --- | --- |
| `python` | Installs from the hash lock, fails if a lock no longer matches its requirements files, then ruff, mypy, pytest against a real Chroma and a real Postgres with pgvector |
| `dependency-audit` | pip-audit over every Python lock |
| `web` | typecheck, lint, Vitest, production build |
| `images` | Builds all 10 images (v1 and v3), enforces per-image size budgets, scans with Trivy (fails on `HIGH`/`CRITICAL`), generates SPDX SBOMs with Syft, and proves each image starts |
| `stack` | Starts the full Compose stack and runs `scripts/smoke.sh` against it, including a real sign-up, then `scripts/gateway-failure-check.sh`, which stops web and checks the gateway reports it honestly, `scripts/replica-failover-check.sh`, which kills a `rag-service` replica and checks the gateway fails over to the other, and `scripts/restore-check.sh`, which restores a backup into a second stack and compares the two |

### Releases and versions

Versions follow [Semantic Versioning](https://semver.org), cut automatically
from [Conventional Commits](https://www.conventionalcommits.org/) by
[release-please](https://github.com/googleapis/release-please):

- **Pull request titles** use the Conventional Commit form: `fix:` makes a patch
  release, `feat:` a minor one, and `feat!:` or a `BREAKING CHANGE:` footer a
  major one. `docs:`, `test:`, `ci:` and `chore:` make no release.
- **Every merge to `main`** updates one open release PR with the next version
  and its [changelog](.github/CHANGELOG.md) entry.
- **Merging the release PR** tags `vX.Y.Z`, publishes the GitHub release, and
  pushes multi-arch images (`linux/amd64`, `linux/arm64`) to
  `docker.io/sameeralam3127/llm-dev-kit-<service>` as `X.Y.Z`, `X.Y` and `X`
  (when `DOCKERHUB_TOKEN` is configured), and to
  `ghcr.io/sameeralam3127/llm-dev-kit-<service>` (deprecated, kept for one
  release). Pushes to `main` are also published as `latest`.
- **The commits decide the number;** it is never chosen by hand. A
  `Release-As: X.Y.Z` footer exists only to correct a mistake.
- **"v3" is the name of the current plan, not a version.** It changes storage
  incompatibly, so it ships as 2.0.0.

### Dependencies and supply chain

- **Python dependencies are hash-locked.** The `requirements*.txt` files say what
  a service needs; `requirements-dev.lock` and each service's
  `requirements.lock` pin every package, with hashes, and the images and CI
  install only from them. After changing a requirements file, run `make lock`
  and commit the locks with it; CI fails when they disagree. To move a pin,
  run `scripts/lock-python.sh --upgrade-package <name>`.
- **Every published image is multi-arch, signed and documented.** Each image
  (`linux/amd64` and `linux/arm64`) in
  `docker.io/sameeralam3127/llm-dev-kit-<service>` (and deprecated
  `ghcr.io/sameeralam3127/llm-dev-kit-<service>` for one release) carries
  per-platform SPDX SBOMs, SLSA build provenance and a keyless
  [cosign](https://docs.sigstore.dev/) signature from this repository's release
  workflow. Each GitHub release also lists the image digests, the per-platform
  SBOMs and a `SHA256SUMS` file.

> [!NOTE]
> The first-party Python package names (`ldk-core`, `devkit-common`, and
> `ldk-plugin-*`) are not published on PyPI. Docker images and CI install them
> from local source paths with hash-locked third-party requirements to prevent
> dependency confusion.

To check an image before you run it:

```bash
IMAGE=docker.io/sameeralam3127/llm-dev-kit-rag-service:latest

# Signed by this repository's publish workflow, and logged in Sigstore's transparency log
cosign verify "$IMAGE" \
  --certificate-identity-regexp '^https://github.com/sameeralam3127/llm-dev-kit/\.github/workflows/publish\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# Built by this repository's workflow, from a commit in it
gh attestation verify "oci://$IMAGE" --repo sameeralam3127/llm-dev-kit

# The packages inside it (per architecture)
docker buildx imagetools inspect "$IMAGE" --format '{{ json (index .SBOM "linux/amd64").SPDX }}'
docker buildx imagetools inspect "$IMAGE" --format '{{ json (index .SBOM "linux/arm64").SPDX }}'
```

<details>
<summary><b>Project layout</b></summary>

```
web/                     Next.js app: chat, accounts, admin console, identity service
  src/server/identity/     roles, signing keys, access tokens, API keys
  src/server/services/     every database write and ownership check
services/
  core/                    ldk_core: interfaces, plugin registry, auth, errors, logging
  plugins/                 ollama, litellm, chroma, loader_pdf, loader_docx, chunker_fixed, chunker_recursive, tools, auth
  llm_service/             model routing
  rag_service/             retrieval, grounded chat, /v1, ingestion, cache
  mcp_service/             MCP server
  core_api/                v3: Postgres schema, workspaces, ingestion jobs, hybrid search, /v1
  ingest_worker/           v3: the background ingestion worker
  model_gateway/           v3: the only path to a model; sovereign mode and audit
nginx/nginx.conf         the gateway
docs/                    setup, usage, the v2 plan and migration notes, the v3 roadmap
tests/                   Python unit, contract and service tests
samples/                 the quick start's PDF and the script that generates it
scripts/quickstart.sh    one command to a cited answer, timed (make quickstart)
scripts/smoke.sh         smoke test of a running stack (make smoke, CI's stack job)
scripts/gateway-failure-check.sh  what the gateway says with web down (make gateway-check)
scripts/replica-failover-check.sh  failover across rag-service replicas (make replica-check)
scripts/backup.sh, restore.sh, restore-check.sh  backups and a tested restore (make backup, restore, restore-check)
scripts/lock-python.sh   the Python hash locks: write, --check, --audit (make lock)
Makefile                 the same checks CI runs: make check, make e2e
```

</details>

## Project status

**v1.3.0 ("v3" Milestone 1) is landing on `main`** (2026-12-13). The default
`docker compose up` keeps the v1 stack running with SQLite and Chroma, while
`compose.lite.yml` (`make lite-up`) runs the hardened v3 secure core on Postgres
16 + pgvector, `core-api`, `model-gateway`, `ingest-worker`, and `edge`, with
`scripts/migrate_sqlite_to_pg.py` to copy existing accounts and chats across.
Every release is listed in [the changelog](.github/CHANGELOG.md).

| Release | When | What |
| --- | --- | --- |
| [v1.0.0](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.0.0) | October 2026 | First release |
| [v1.1.0](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.1.0) | November 2026 | Security and reliability: a setup code for the first admin, closed registration that covers GitHub and single sign-on, sign-in rate limits, PDF parsing limits, a Content-Security-Policy, bounded model options, and simultaneous sends that no longer lose messages |
| [v1.1.1](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.1.1) | November 2026 | Large PDFs embedded in batches, cached answers on `/v1`, race-condition fixes, and a web image a quarter of the size |
| [v1.2.0](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.2.0) | December 2026 | `make quickstart`, backup and restore with a tested restore, fast failover between rag-service replicas, signed images with SBOMs and provenance, hash-locked Python installs, and the new logo |
| 1.3.0 | December 2026 | v3 Milestone 1 ("secure core"): Postgres + pgvector (`compose.lite.yml`), `core-api`, `model-gateway` with sovereign mode by default, `ingest-worker`, hardened `edge` gateway, SQLite-to-Postgres migration, admin-managed SSO presets (no bundled Keycloak), OpenTelemetry + in-app observability, DOCX loader, recursive chunker, log rotation & retention, committed Prisma migrations, and placeholder `AUTH_SECRET` rejection |

| | Area | |
| :---: | --- | --- |
| ✅ | Core | Interfaces, plugin registry, contract tests, CI gate |
| ✅ | Authentication | Tokens, API keys, roles, admin-managed SSO presets, and multi-issuer OIDC. Breaking for `/v1`: see [MIGRATION.md](docs/v2/MIGRATION.md) |
| ✅ | Admin console | Overview, users, API keys, documents, sign-in providers, observability, feedback, health and settings |
| ✅ | Operations | Quick start, backup and restore, replica failover, migrations, log rotation and retention |
| ✅ | v3 secure core | Milestone 1 steps (a)–(g) complete: Postgres + pgvector schema, workspace API keys, ingestion queue, hybrid search, `model-gateway`, `compose.lite.yml`, and `scripts/migrate_sqlite_to_pg.py` |
| ✅ | v3 sign-in and observability | SSO providers managed from the admin console with presets for Entra ID, Okta, GitLab and Auth0 (no bundled Keycloak), OpenTelemetry tracing, and an admin page of usage, requests and answer feedback |
| ✅ | Sovereign mode end to end | Enforced by default in `llm-service`, `model-gateway`, and `compose.lite.yml` (`internal: true` network isolation) |
| ⏳ | Per-user documents | Personal workspaces, after v3; v3 keeps one shared team workspace |
| ✅ | Distribution | Multi-arch images (`linux/amd64`, `linux/arm64`), Docker Hub primary + GHCR deprecation window, Trivy/Syft/size-budget CI gates, single-file `deploy/compose.standalone.yml` |
| ⏳ | Orchestration | Helm chart / Kubernetes (#41), cloud guides (#42) |

**Good to know today:**

- Documents are shared by every user in one shared team workspace; personal
  workspaces come in a later milestone.
- Models whose names end in `-cloud` run on ollama.com, not on your machine;
  the admin console lists them separately and sovereign mode refuses them by default.
- Run the v3 secure core locally with `make lite-up` (`compose.lite.yml`), or
  keep using the default `docker compose up` stack and migrate data later with
  `scripts/migrate_sqlite_to_pg.py`.
- Known security problems are tracked in the open on the project's issue
  tracker.

**Next:** Milestone 1 ("secure core") is complete and merged to `main` for
1.3.0. Later milestones (layout-aware Docling parsing, object storage, personal
workspaces) are outlined in [docs/v3/ROADMAP.md](docs/v3/ROADMAP.md).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `required variable AUTH_SECRET is missing` | Add one: `echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env` |
| "No local models" in the model picker | Check `ollama list`, and that `.env` has no `OLLAMA_HOST=http://localhost:11434` line |
| `401` from the API | Send `Authorization: Bearer sk-ldk-…`; a revoked key stops working within a minute |
| `403` from the API | Your role cannot do that: only `user` and `admin` add documents |
| Your new account is not the admin | Run the interactive setup command for that email, then sign up again with the account password and the issued code |
| "Too many sign-in attempts" | Wait a few minutes: 10 attempts a minute per address, 5 failed attempts per email every 15 minutes |
| A PDF upload is refused with a limit | It has more than 2,000 pages, 4 million characters, takes over 60 seconds to read, or makes more than 10,000 chunks; split it into parts |
| Nothing at `localhost:8080` | `docker compose ps`; if services show `Exited`, run `docker compose up -d` |

More in [docs/setup.md](docs/setup.md#troubleshooting).

## Documentation

| Guide | Read it to |
| --- | --- |
| [docs/setup.md](docs/setup.md) | Install step by step and fix common problems |
| [docs/usage.md](docs/usage.md) | Add documents, chat, and bring in your team |
| [docs/backup.md](docs/backup.md) | Back up an instance, restore it, and prove the restore works |
| [CHANGELOG.md](.github/CHANGELOG.md) | See what changed in each release |
| [SECURITY.md](.github/SECURITY.md) | Report a vulnerability privately |
| [CONTRIBUTING.md](.github/CONTRIBUTING.md) | Set up, run the checks and open a pull request |
| [docs/v2/MIGRATION.md](docs/v2/MIGRATION.md) | Upgrade clients to API keys |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Understand request flows and the Docker build |
| [docs/concepts/rag.md](docs/concepts/rag.md) | Follow a PDF and a question through the RAG pipeline |
| [docs/v2/PLAN.md](docs/v2/PLAN.md) | See how the v1 features were planned and built |
| [Observability](docs/v3/OBSERVABILITY.md) | Run the optional OpenTelemetry stack and verify v3 traces and dashboards |
| [docs/v3/ROADMAP.md](docs/v3/ROADMAP.md) | See where the project is going next |
| [web/README.md](web/README.md) | Work on the web app |

## License

[MIT](LICENSE) © 2025 Sameer Alam
