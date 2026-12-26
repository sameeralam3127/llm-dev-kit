# Migrating to v2

The breaking changes, in the order they land, and what to do about each. Each
section says which phase introduced it; everything else in v2 is additive.

## Phase 4 — Authentication: the `/v1` break

### What changed

Until now, anyone who could reach the gateway could call every API: chat,
`/v1`, PDF ingest, even clearing the index. Now every API call needs a
credential, and the Python services check it themselves rather than trusting
the gateway.

| | Before | Now |
| --- | --- | --- |
| `/v1/*`, `/api/rag/*`, `/api/llm/*` without a credential | works | **401** `unauthorized` |
| `Authorization: Bearer …` on `/v1` | a cloud provider key to spend on this request | **who you are**: a personal API key or an access token |
| `/api/rag/ingest/pdf` | anyone | role `user` or `admin` |
| `/api/rag/documents/*`, `/api/rag/cache/*` | anyone | role `admin` |
| `/api/rag/health`, `/api/llm/health` | public | still public |
| The web app's chat | unchanged | unchanged; it sends each user's own token behind the scenes |

Request and response bodies, paths and the SSE framing are unchanged, so any
OpenAI SDK keeps working once it has a key.

**Roles.** Every account has one:

| Role | Can |
| --- | --- |
| `viewer` | chat, list models |
| `user` | the above, and add documents |
| `admin` | the above, and clear the index and the cache |

The first account ever registered becomes the admin. On an existing install,
the earliest account is promoted when the web app starts. Everyone else is a
`user`. An admin changes roles under account menu → **Admin** → **Users**.

### What to do

1. **Upgrade** as usual: `git pull`, then `docker compose up -d --build`.
2. **Create an API key** for each script or client: in the web app, open the
   account menu (bottom left) → **API keys** → **Create**. The key
   (`sk-ldk-…`) is shown once. It acts as you, with your role, until you
   revoke it.
3. **Send it as the Bearer token.**

   ```bash
   curl http://localhost:8080/v1/models -H "Authorization: Bearer sk-ldk-…"
   curl -X POST http://localhost:8080/api/rag/ingest/pdf \
     -H "Authorization: Bearer sk-ldk-…" -F "file=@handbook.pdf"
   ```

   ```python
   from openai import OpenAI
   client = OpenAI(base_url="http://localhost:8080/v1", api_key="sk-ldk-…")
   ```

4. **MCP**: set `LDK_API_KEY` to a key, in `.env` or in your MCP client's
   `env` (see `mcp.json`). Without it every tool call returns 401.
5. **Per-request cloud keys on `/v1` are gone.** The Bearer now says who you
   are, so it can no longer also carry an OpenAI or Gemini key. Put cloud keys
   in `.env` (`OPENAI_API_KEY`, …) so everyone can use those models. The
   `api_key` field in the body of `/api/rag/chat` still works as before;
   Phase 3 (sovereign mode) decides its future.
6. **If the web app talks to a third-party backend** (raw Ollama, a hosted
   API) through `LLM_BASE_URL`, keep `LLM_API_KEY` set to that backend's key.
   Against this repo's rag-service, leave it unset: the old `sk-local`
   placeholder now means "unset".

Revoking a key takes effect within a minute: each service caches a verified
key for at most 60 seconds.

### The escape hatch: `ALLOW_LEGACY_ANONYMOUS` (removed in 2.0.0)

The 1.x releases kept `ALLOW_LEGACY_ANONYMOUS=true` for clients that could not
move to API keys at once: a call without a credential got full admin access,
and a Bearer that was not a key or token was forwarded as a cloud provider key
on `/v1`.

**2.0.0 removes it.** The setting is ignored, every call without a valid
credential gets `401` (only `/health` is public), and a caller's Bearer is never
forwarded as a cloud key: cloud models use the keys llm-service is configured
with. Before upgrading, give every client a personal API key and delete the
line from `.env`.

### Accounts are no longer linked by email

GitHub sign-in used to attach itself to any local account with the same email
address (`allowDangerousEmailAccountLinking`). Whoever controlled a GitHub
account with your address could sign in as you. That is off. A GitHub or
single-sign-on login whose email already has an account now stops with a
message on the sign-in page. Sign in with that account's password instead.

### New, optional: single sign-on

`docker compose --profile sso up` adds Keycloak at `/sso` with a ready-made
realm. The settings are in the "Single sign-on" section of `.env.example`.
Keycloak users get an account in the web app on first sign-in, with the
`user` role.

---

## Migrating to v3 (`compose.lite.yml`)

The v3 stack runs alongside v1 via `compose.lite.yml` using PostgreSQL 16 +
pgvector, Docker secrets, `core-api`, `ingest-worker`, and `model-gateway`.

1. **Generate Docker secrets** (never committed, stored under `./secrets/`):

   ```bash
   scripts/init-secrets.sh
   ```

2. **Start the v3 stack** (this pushes the `app` Prisma schema and runs `core-migrate` for the `core` Alembic schema):

   ```bash
   docker compose -f compose.lite.yml up -d --build --wait
   ```

3. **Copy existing SQLite state to Postgres** (accounts, OAuth links, sessions, SSO providers, personal API keys, folders, chats, messages, feedback, and audit history):

   ```bash
   python scripts/migrate_sqlite_to_pg.py \
     --sqlite /path/to/web.db \
     --pg-url "$(cat secrets/web_database_url)" \
     --dry-run
   ```

   Re-run without `--dry-run` to apply. SQLite is opened read-only and left untouched, and re-running the script is idempotent.

4. **Re-upload documents:** v1 Chroma vectors are not migrated; upload your PDFs in the `/admin/documents` console so `ingest-worker` indexes them into `core.chunks`.
5. **Internal streaming protocol:** `core-api` streams `/v1/chat/completions` as Server-Sent Events (`text/event-stream`) rather than NDJSON.
6. **External `/v1` scripts:** `core-api` rejects v2 personal API keys (`401`) and requires a workspace-scoped API key from `/api/v1/workspaces/{id}/api-keys`.

---

## Phase 9 (M7) — Docker Hub registry, multi-arch images, and single-file install

### What changed

- **Primary registry moved to Docker Hub:**
  `docker.io/sameeralam3127/llm-dev-kit-<service>` is now the canonical image
  name across all 10 published images (v1: `gateway`, `web`, `llm-service`,
  `rag-service`, `mcp-service`; v3: `edge`, `web-pg`, `core-api`,
  `model-gateway`, `ingest-worker`).
- **GHCR deprecation:** `ghcr.io/sameeralam3127/llm-dev-kit-<service>` keeps
  publishing for **one release** with a deprecation warning in the publish
  workflow, after which only Docker Hub will receive new tags.
- **Multi-arch manifests:** every published image is built with Buildx for both
  `linux/amd64` and `linux/arm64`, with per-platform SPDX SBOMs and keyless
  cosign signatures.
- **Single-file install:** [`deploy/compose.standalone.yml`](../../deploy/compose.standalone.yml)
  runs the published stack from one downloaded file (`nginx.conf` is now baked
  into the `gateway` image, so no host bind mounts or repository clone are
  needed).

### What to do

1. **New installs (no clone, no build):**

   ```bash
   curl -fsSL https://raw.githubusercontent.com/sameeralam3127/llm-dev-kit/main/deploy/compose.standalone.yml -o compose.yml
   echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
   docker compose pull && docker compose up -d --wait
   ```

2. **Existing installs pulling from GHCR:** switch to Docker Hub (the default)
   or pin explicitly via `.env`:

   ```bash
   LDK_REGISTRY=docker.io/sameeralam3127
   LDK_IMAGE_TAG=1.4.0   # or latest
   ```

   To stay on GHCR temporarily during the one-release transition window, set
   `LDK_REGISTRY=ghcr.io/sameeralam3127`.

3. **Repository maintainers:** add the `DOCKERHUB_TOKEN` repository secret in
   GitHub Settings → Secrets and variables → Actions (and optionally
   `DOCKERHUB_USERNAME` if different from the repository owner). Until
   `DOCKERHUB_TOKEN` is set, `.github/workflows/publish.yml` skips Docker Hub
   with a warning annotation and continues publishing to GHCR.

4. **PyPI dependency-confusion note (#11):** first-party Python packages
   (`ldk-core`, `devkit-common`, `ldk-plugin-*`) are not registered on PyPI.
   Install them only from local source paths with `--no-deps` and hash-locked
   third-party requirements until those names are reserved or published.
