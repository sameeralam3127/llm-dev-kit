# Web — AI Chat Application

A production-ready chat front end for LLM Dev Kit: Next.js 15 (App Router),
React 19, TypeScript, Tailwind CSS and shadcn/ui components.

It talks to **any OpenAI-compatible `/v1` endpoint**. By default that is this
repo's `rag-service`, so answers come back grounded in your indexed PDFs and
GitHub docs — but the same build works against raw Ollama or a hosted API by
changing one environment variable.

> This is the project's frontend. It replaced the earlier static `ui/`
> (React + Vite) page, which was removed — nginx now reverse-proxies this app
> at `/` instead of serving files from disk.

## Quick start

```bash
cd web
npm install
cp .env.example .env          # then set AUTH_SECRET
openssl rand -base64 32       # paste into AUTH_SECRET

npm run db:deploy             # create the SQLite schema from prisma/migrations
npm run db:seed               # optional demo account + example chat
npm run dev                   # http://localhost:3000
```

The seed creates `demo@example.com` / `demo-password-1`.

Point `LLM_BASE_URL` at a running backend:

| Backend | Value |
| --- | --- |
| rag-service directly | `http://localhost:8020/v1` |
| via the nginx gateway | `http://localhost:8080/api/rag/v1` |
| Ollama directly | `http://localhost:11434/v1` |

## Features

**Conversations** — multiple sessions, persistent history, folders with colours,
pin to top, rename. The sidebar groups chats by recency (Pinned, Today,
Yesterday, Previous 7 / 30 days, Older) and collapses to an icon rail.

**Command palette** — ⌘K / Ctrl+K searches every chat on the server, titles and
message bodies, and runs actions: new chat, new folder, sidebar, theme. It is a
combobox driven entirely from the keyboard. Shortcuts: ⇧⌘O new chat, ⌘B sidebar.

**Design** — a restrained, enterprise palette: neutral slate surfaces and a
single blue accent, with light, dark and system themes (system by default). Both
themes keep text and the accent at WCAG AA contrast. Motion is limited to short
entrance transitions, the "Thinking" indicator and a theme switch revealed from
the control you used (View Transitions API); all of it is CSS and stops under
`prefers-reduced-motion`. Colours are tokens in `src/app/globals.css`; changing the
brand colour means changing `--primary` and `--ring` in each theme.

**Messages** — token-by-token streaming with a stop button; edit a message to
rewind the conversation and regenerate from that point; regenerate an answer
while keeping the previous one reachable through a `‹ 2/3 ›` control; copy a
message, copy a deep link to it, or publish the whole chat as a revocable
read-only link.

**Rendering** — GitHub-flavoured Markdown, syntax-highlighted code blocks with
per-block copy and soft-wrap toggle, tables that scroll instead of breaking the
layout.

**Accessibility** — keyboard reachable throughout, visible focus rings, skip
link, labelled landmarks and live regions, `prefers-reduced-motion` respected,
zoom not disabled. Screen readers get one "loading conversation" announcement
rather than one per skeleton block.

**Admin usage** — the overview page shows chats and messages per user and model.
The grouping runs in the database (`usageByUserAndModel` in `admin-service.ts`)
and returns the 50 heaviest rows, so its cost does not grow with the number of
chats. There is no "active sessions" figure: sessions are JWTs, so the server
holds no session list to count.

**Admin sign-in providers** — enable GitHub, Google and one or more internal
OpenID Connect providers in the admin console. The app encrypts client secrets
at rest and updates the sign-in page as soon as the settings are saved.

**Audit log** — admin actions (role changes, key revocations, uploads, clears)
are written to the `AuditEvent` table, with the role change committed in the
same transaction as the change. SQLite triggers (installed at startup) make
the table append-only. That protects against bugs and stray queries, not
against someone with write access to the database, who can drop the triggers.
Entries hold names, counts and key prefixes, never keys, tokens or file content.
The Audit log page reads it, newest first and filterable.

**Uploads** — each console upload is an `IngestionJob` row (running, succeeded
or failed, with chunks, duration and any error), shown on the Documents page.
Files sent straight to the API bypass the console and are not recorded.

**Plugins** — Health & settings lists what each Python service has installed,
from `GET /plugins` on llm-service and rag-service (admin scope). It shows
identity, version, enabled state and declared permissions, never configuration.
It is read-only: a toggle would reach one replica and vanish on restart.

**Rate limits** — every limit lives in `RATE_LIMITS` (`server/rate-limit.ts`);
the routes read it and the admin Health & settings page lists it, read-only.

**Dashboards** — set `GRAFANA_URL` to add a link on the admin health panel.

## Architecture

```
src/
├── app/
│   ├── (auth)/                 sign-in and registration
│   ├── (chat)/                 authenticated shell + chat pages
│   ├── share/[shareId]/        public read-only view
│   ├── api/                    route handlers, including public `/api/health`
│   ├── error.tsx               route-level error boundary
│   └── global-error.tsx        root-layout crash fallback
├── components/
│   ├── ui/                     shadcn primitives
│   ├── chat/  sidebar/  markdown/  auth/  layout/  skeletons/
│   └── error-boundary.tsx      subtree boundary for smaller pieces
├── hooks/                      streaming, data fetching, clipboard, scroll
├── lib/
│   ├── llm/                    provider adapter + SSE parser
│   ├── auth/                   edge-safe config split from Node adapter
│   ├── validations/            Zod schemas shared by client and server
│   └── api-client.ts           typed fetch wrapper
├── server/                     services, DTO mappers, HTTP helpers
├── stores/                     Zustand UI state
└── types/                      domain and protocol types
```

Three boundaries do most of the work:

**`ChatProvider`** (`lib/llm/types.ts`) is the seam to the model host. Swapping
backends means writing one adapter, not touching routes or components.

**Services** (`server/services/`) own every ownership check and all history
mutation. Route handlers only parse, delegate and serialise — no handler
queries the database directly.

**The stream protocol** (`types/chat.ts`) is a discriminated union of `meta`,
`delta`, `done` and `error` frames, so client and server cannot drift.

### Streaming

`POST /api/chat` opens a `text/event-stream`. Failures before the stream opens
come back as normal JSON errors; once it is open, they arrive as an `error`
frame — the client only handles one shape.

Two details that matter in practice:

- **Partial answers are never lost.** Whether the user hits Stop, the tab
  closes, or the model host dies mid-sentence, whatever was generated is written
  to the database in the stream's `finally` path. A cancelled generation is
  recorded as `truncated`, not as an error, because stopping was a choice.
- **Tokens are batched per animation frame.** A fast local model emits far more
  tokens than the screen can paint; committing each one individually turns into
  hundreds of renders a second.
- **Only the growing message re-renders.** `ChatView` hands memoised children
  stable callbacks, so finished messages, the header and the composer skip the
  per-frame renders while an answer streams (`chat-view.test.tsx` pins this).
- **Only the growing block re-parses.** `Markdown` splits an answer into
  top-level blocks (`lib/markdown-blocks.ts`) and memoises each, so a frame
  costs one block's parse instead of the whole answer's. Streaming a
  12,000-character answer dropped from ~2,050 ms to ~170 ms of render work
  (`npm run bench`).
- **Highlighting loads on demand.** highlight.js lives in its own chunk
  (`components/markdown/highlight.ts`), fetched only when an answer contains
  code, and a code block is highlighted once it closes rather than on every
  frame. That took ~47 kB off the chat and share pages' first load.

`X-Accel-Buffering: no` is set because nginx buffers proxied responses by
default, which would silently defeat streaming behind the gateway.

### Edit and regenerate

Editing a message or regenerating an answer **rewinds** the conversation:
everything after that point is deleted, because a reply the user rewound past
can no longer be consistent with what follows it. The content being replaced is
archived to `MessageVersion` first, so nothing is destroyed — the UI pages
through previous answers instead of losing them.

### Database

Prisma with SQLite by default: no setup, file-backed, survives restarts. The
schema deliberately avoids enums, `Json` and scalar lists, so it runs on
Postgres unchanged apart from the provider. The image chooses at build time:

```bash
docker build --build-arg DATABASE_PROVIDER=postgresql -t llm-dev-kit-web:pg web
# DATABASE_URL=postgresql://user:pass@postgres:5432/ldk?schema=app
```

`?schema=app` keeps the web app's tables in their own Postgres schema, beside
core-api's `core` schema in the same database (the v3 lite profile). Locally,
`node prisma/use-provider.mjs postgresql` switches the checked-out schema; do
not commit that. Where the two databases differ (the audit log's append-only
triggers, case-insensitive search), the code asks `lib/db-kind.ts`.

Roles and folder colours are stored as strings and narrowed back to union types
in `server/mappers.ts`.

### Auth

Auth.js v5 with JWT sessions. `lib/auth/config.ts` is the edge-safe half —
no Prisma, no bcrypt — so `middleware.ts` stays deployable to the edge runtime;
`lib/auth/index.ts` adds the Prisma adapter and the credentials provider.

Sign-in compares against a dummy hash when no user exists, so a wrong email and
a wrong password take the same time and the endpoint does not leak which
addresses are registered. `callbackUrl` is restricted to same-origin relative
paths to prevent an open redirect.

In **Admin → Sign-in providers**, choose GitHub, Google or an internal OpenID
Connect provider. Register the displayed callback URL with the provider, enter
its client ID and secret, and save with the provider enabled. For OpenID Connect,
also enter the issuer URL, such as `https://login.example.com/realms/team`, and
add a server-side issuer URL if the app reaches the same provider over a private
network address. GitHub and Google use their built-in endpoints. Any number of
OpenID Connect providers can be enabled at once.

The **Provider type** in the Add dialog has presets that derive the issuer from
one value: Microsoft Entra ID (directory tenant ID, giving
`https://login.microsoftonline.com/<tenant-id>/v2.0`), Okta (domain, giving
`https://<domain>`), GitLab (`https://gitlab.com` or a self-managed address)
and Auth0 (domain, giving `https://<domain>/`). They live in
`src/lib/sso-presets.ts`. A preset saves an ordinary `oidc-<slug>` provider,
and the derived issuer passes the same validation as a typed one.

The settings saved in the admin console take precedence over environment
defaults for that provider. Issuer URLs must use HTTPS, except on localhost or a
private-network host such as a Compose service. Changing the issuer of the
original `AUTH_KEYCLOAK_*` provider moves it to a new connection for good: people who
signed in through it before cannot sign in with those accounts through it again.

Client secrets saved there are encrypted at rest under a key derived from
`AUTH_SECRET` and never sent back to the browser. To rotate `AUTH_SECRET`, set
`AUTH_SECRET_PREVIOUS` to the old value and restart: the web app re-encrypts the
saved secrets under the new value at startup, then you can remove it. Without
it, the admin console reports a saved secret it cannot read, and it can be
entered again.

A first external sign-in creates a regular user if the registration policy
permits it. If an account already uses that email, the
attempt returns `OAuthAccountNotLinked` without linking the accounts.

### Identity for the Python services

This app is the identity service the rest of the stack trusts
(`server/identity/`):

- **Roles.** `User.role` is `admin`, `user` or `viewer` (`lib/roles.ts`, which
  must match `ldk_core.auth`). With the configured web app running, issue a code
  in a trusted interactive terminal using `npm run admin:setup -- admin@example.com`.
  Sign up with that email and the code. If the account already exists, use its current password.
  The database stores an email-bound digest that expires after 15 minutes. The
  sign-up transaction spends the code when it grants the role. Issuing a new code
  replaces the pending one. On upgrade, apply the schema and replace any older
  web replicas. Previously logged setup codes are invalid on the upgraded app.
  Upgrading a database that predates roles still promotes its earliest account once.
- **Access tokens.** Every call to rag-service carries a 5-minute RS256 token
  for the signed-in user (`sub`, `roles`, `scope`, `iss`, `aud`), minted from
  the role in the database, so a demotion bites within one token lifetime.
- **Signing keys** live in `SigningKey`, their private half AES-256-GCM
  encrypted under a key derived from `AUTH_SECRET`. A new key is made every 30
  days, and `/.well-known/jwks.json` publishes the public halves. A changed
  `AUTH_SECRET` rotates instead of failing.
- **Personal API keys** (`sk-ldk-…`) are stored as SHA-256 hashes and shown
  once. `POST /api/identity/token` exchanges one for an access token; the
  Python services call it and cache the result for a minute.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Generate Prisma client, then production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | Vitest (jsdom): Markdown splitting, render counts, streaming behaviour |
| `npm run bench` | Streaming render cost, old vs new Markdown (not run in CI) |
| `npm run db:deploy` | Apply the committed migrations; what Compose's `web-migrate` service runs |
| `npm run db:migrate` | Create a migration from a schema change, and apply it |
| `npm run db:push` | Prototype a schema change without a migration (then create one with `db:migrate`) |
| `npm run admin:setup -- <email>` | Issue the first administrator's one-time code from an interactive terminal |
| `npm run db:seed` | Demo account and example chat |
| `npm run db:studio` | Prisma Studio |

## Changing the database schema

Schema changes ship as committed migrations in `prisma/migrations`. In Compose,
the one-off `web-migrate` service applies them (`node prisma/migrate.mjs`) and
exits, and `web` starts only after it succeeds. The server never changes the
schema itself, so replicas never race on it, and a change that would lose
data stops the stack instead of starting on a stale schema.

To change the schema:

1. Edit `prisma/schema.prisma`.
2. Run `npx prisma migrate dev --name <what-changed>`, for example
   `--name add_chat_tags`. This writes `prisma/migrations/<timestamp>_<name>/migration.sql`,
   applies it to your local database, and regenerates the client.
3. Read the generated SQL. SQLite rebuilds a table to change a column, so check
   that nothing is dropped that holds data.
4. Commit the migration folder with the schema change.

Databases created before migrations existed (by `prisma db push`, up to 1.3)
are upgraded by the same step on their first start: it brings them to the
current schema without dropping data (it refuses if it would), records them as
already at `0_init`, then applies anything newer. `docker compose logs
web-migrate` shows which case ran.

## Environment

| Variable | Required | Default | Notes |
| --- | :---: | --- | --- |
| `DATABASE_URL` | ✓ | `file:./dev.db` | |
| `AUTH_SECRET` | ✓ | — | ≥ 32 chars, not a placeholder; `openssl rand -base64 32` |
| `AUTH_URL` | | `http://localhost:3000` | Public origin |
| `LLM_BASE_URL` | | `http://localhost:8080/api/rag/v1` | OpenAI-compatible `/v1` |
| `CORE_API_URL` | | — | v3 core-api base URL (the lite profile). When set, chat goes to its `/v1` in the instance's shared team workspace instead of `LLM_BASE_URL`; each user's role there follows their web role (admin → owner, user → editor, viewer → reader) |
| `WEB_SERVICE_TOKEN` | with `CORE_API_URL` | — | The web app's credential for core-api's internal calls that keep team roles in step; must equal core-api's `WEB_SERVICE_TOKEN` (≥ 32 chars) |
| `LLM_API_KEY` | | — | Only for a third-party backend. Unset (or `sk-local*`) sends each user's own access token, which rag-service requires |
| `IDENTITY_ISSUER` / `IDENTITY_AUDIENCE` | | `llm-dev-kit-web` / `llm-dev-kit` | `iss` and `aud` of access tokens; must match `AUTH_ISSUER` / `AUTH_AUDIENCE` on the Python services |
| `DEFAULT_MODEL` | | `llama3.1` | |
| `LLM_REQUEST_TIMEOUT_MS` | | `120000` | |
| `ALLOW_REGISTRATION` | | `true` | `false` locks to existing users: no password sign-up, and no new accounts from a first GitHub or SSO sign-in |
| `AUTH_SECRET_PREVIOUS` | | — | Only while rotating `AUTH_SECRET`: the old value, so saved sign-in provider secrets are re-encrypted under the new one |
| `AUTH_SSO_CREATE_USERS` | | `false` | With registration closed, still create a user on a first sign-in through an internal OpenID Connect provider. Only for identity providers you control |
| `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET` | | — | Both needed to enable OAuth |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | | — | Both needed to enable Google sign-in via environment |
| `AUTH_KEYCLOAK_ID` / `_SECRET` / `_ISSUER` | | — | All three enable single sign-on; `_INTERNAL_ISSUER` is how the server reaches the same issuer from inside Docker |

Configuration is validated with Zod at startup (`lib/env.ts`), so a missing or
malformed value fails immediately with a readable message rather than surfacing
as a 500 in the middle of a stream.

## Running in the compose stack

The app is a core service in the root `docker-compose.yml` — no overlay needed:

```bash
cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up --build
```

It is reached through the nginx gateway on **http://localhost:8080**, not
directly — the container publishes no host port of its own. Inside the network
it talks to `rag-service:8020` directly rather than looping back out through
nginx, and its SQLite file lives on the `web_data` volume so history survives
container replacement.

nginx routes by longest-prefix match: `/v1/`, `/api/rag/`, `/api/llm/` and
`/webhooks/` go to the Python services, and everything else — including this
app's own `/api/auth`, `/api/chat`, `/api/chats`, `/api/folders` and
`/api/models` — falls through to `location /`. The gateway's existing
`proxy_buffering off` is what allows SSE tokens through in real time.

## Production notes

Before putting this in front of real users:

- **Password sign-in is rate limited** before bcrypt runs: 10 attempts a
  minute per client address, and 5 failed attempts per email every 15
  minutes (unknown emails count too). A correct password clears that email's
  failures. The per-address limit relies on the gateway's `X-Real-IP`; reached
  directly on :3000 a client can set that header itself, which is why the
  per-email limit exists.
- **API key exchange limits failures only.** The Python services exchange
  `sk-ldk-` keys at `/api/identity/token`. A valid key is never limited; 60
  invalid keys a minute per caller address are answered with 401, after which
  that address gets 429 with `Retry-After`. The services reach this route
  from inside the network, so they share one address and one failure budget:
  a flood of made-up keys slows other invalid callers, never valid ones.
- **Content-Security-Policy** is set per request in `middleware.ts`
  (`lib/security/csp.ts`): scripts run only with that response's nonce, so
  injected markup cannot run script. Images load only from this app and
  GitHub avatars, so a model answer cannot make the browser send data to
  another host; an image link in an answer from elsewhere does not display.
  `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` are
  `same-origin`. There is no `Cross-Origin-Embedder-Policy`: `require-corp`
  would block GitHub avatars, and nothing here needs cross-origin isolation.
  Reading the nonce renders every page per request.
- **Rate limiting is per-process.** `server/rate-limit.ts` is an in-memory
  fixed-window limiter — enough to blunt credential stuffing on a single
  instance. Behind more than one replica it becomes per-replica, and a restart
  resets it; move it to Redis (the compose stack already runs one) before
  treating it as a quota.
- **SQLite runs on one connection** (`lib/db.ts` adds `connection_limit=1`).
  With several, a writer waiting for SQLite's lock ties up one of the query
  engine's threads (one per CPU), and simultaneous chat turns stalled until
  their transactions expired. One connection queues the work instead.
- **Move off SQLite** for concurrent writers: build the image for Postgres, as
  described under Database above.
- **Set `AUTH_SECRET` to a real random value**, one per deployment. The app
  refuses to start without one, and refuses an example value such as
  `replace-me-…`.
