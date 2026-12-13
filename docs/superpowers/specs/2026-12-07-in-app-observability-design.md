# In-app LLM observability: usage, requests and feedback

Date: 2026-12-07 · Base branch: `v3` · Branch: `feat/in-app-observability`

## Intent

Admins want lightweight observability inside the admin console, in the spirit of
Arize Phoenix, without running a separate stack. They need to see how the
models are used (tokens, speed, errors), inspect individual answers, and find
the bad ones. The Grafana/Tempo profile on
`codex/issue-16-opentelemetry-observability` stays an optional, deeper tool.
This feature must not depend on it.

## Goals

1. **Usage:** tokens, latency, time to first token and errors on every
   answer, shown per day, per model and per user.
2. **Requests:** a list of recent answers. Each row shows time, user, model,
   tokens, latency, flags and rating. A row opens a detail view with the
   question, answer, sources and timings.
3. **Feedback (eval):** thumbs up/down with an optional comment on every
   assistant answer in chat. Admins review thumbs-down and auto-flagged
   answers on one page.
4. **Automatic flags** on every answer, computed with no model call:
   *no sources*, *no citations*, *error*, *cut off*, *slow*.
5. **Ingestion:** the Usage page summarises document uploads from data the
   console already has.

## Non-goals

- LLM-as-judge scoring, test datasets, experiments, prompt playground.
- Cost estimates. The PR for #16 notes there is no verified pricing source.
- Per-RAG-stage timings in the web app. Those live in core-api spans. The
  detail view shows only what the web process measures.
- Replacing or modifying the Grafana/Tempo/Prometheus profile.
- Metrics for API-key (curl) traffic that never passes through the web chat
  path.

## Anti-goals

- Needing Docker services, Grafana or OpenTelemetry for any of this to work.
- Slowing down or breaking the chat stream to record metrics.
- Admins reading conversations silently. Opening an answer's content is
  audited.
- A second authorization model. Use the existing server-side admin role
  checks.

## Constraints (from the code)

- The web app stores every turn in its own Prisma DB (SQLite or PostgreSQL):
  `Message` has `content`, `model`, `error`, `truncated` and `sources`. It
  has no token or timing fields yet.
- `OpenAICompatibleProvider.streamCompletion` yields only text. It does not
  request or parse `usage`.
- core-api (`services/core_api/src/core_api/api/openai.py`) already sends
  `usage` (`prompt_tokens`, `completion_tokens`) and `citations` on its final
  chunk. Generic OpenAI-compatible servers (Ollama, LM Studio, hosted APIs)
  send `usage` only when asked with `stream_options: {include_usage: true}`,
  and some ignore it. Usage may be missing, and every view must show "—"
  rather than 0.
- Regenerate and edit overwrite the assistant `Message` row and archive the
  old text in `MessageVersion`.
- `finalizeAssistantMessage` runs on success, cancel and failure. That is the
  one place to persist metrics.
- The admin console has an audit log (`web/src/server/audit.ts`,
  `AUDIT_ACTIONS`), a nav (`admin-nav.tsx`), an activity chart component and
  the enterprise UI style: neutral surfaces, one blue accent, no gradients.
- The layering is Prisma schema → service → validated route → typed client →
  hook → component (`.claude/skills/add-feature`).

## Approaches considered

| Approach | Trade-off |
|---|---|
| **A. Record on the web chat path, store in the app DB (chosen)** | Works with every backend and with no extra services, and builds on data the app already keeps. It sees only web-chat traffic, with web-side timings. |
| B. Read from Tempo/Prometheus (the #16 branch) | Gets RAG stage timings, but needs the whole stack running, so it fails the "lightweight" goal. It also has no content, so a detail view would still need the DB. |
| C. Bundle Arize Phoenix | The user ruled this out: they want their own stack. |

The user handed the how to Claude. A was chosen because it is the only option
that works without extra services.

## Design

### Data

- `Message` gains nullable fields, set by `finalizeAssistantMessage`:
  `promptTokens Int?`, `completionTokens Int?`, `latencyMs Int?` (request
  start to end), `firstTokenMs Int?`. They describe the latest generation.
  Regenerate/edit resets them, as it already resets `error`, `truncated` and
  `sources`.
- New `MessageFeedback`: `id`, `messageId` (cascade on delete), `userId`,
  `rating` (`up` | `down`), `comment String?` (max 1000 chars), `createdAt`,
  `updatedAt`, unique `(messageId, userId)`. Indexes on `rating, createdAt`.
- Regenerate/edit deletes that message's feedback, because the rated answer
  no longer exists.
- Add an index on `Message(role, createdAt)` for the list and aggregates.
- On `v3` the web schema is applied with `prisma db push` (`npm run
  db:push`). There are no migration files. Every change here is additive
  (nullable columns, a new table, an index), so push applies it without data
  loss on SQLite and PostgreSQL. If the separate `feat/prisma-migrations`
  work lands first, add a migration instead.

### Capturing usage

- `CompletionRequest` gains `onUsage?(usage: { promptTokens?: number;
  completionTokens?: number })`. The provider calls it when a chunk carries
  `usage` with non-negative integers.
- The provider sends `stream_options: { include_usage: true }`. If a backend
  rejects the field with HTTP 400, it retries once without the field and
  remembers that choice for that base URL in memory.
- The chat route records `startedAt`, the first non-empty delta time, and the
  end time, and passes them with usage into `finalizeAssistantMessage`.
  Nothing extra happens per token.

### Flags (computed at read time, not stored)

- *error*: `error` is set.
- *cut off*: `truncated` and no error.
- *no sources*: in core-api mode (`CORE_API_URL` set), the answer has no
  `sources`. Hidden in other modes, where sources are not expected.
- *no citations*: there are sources but the answer text has no `[n]` marker.
- *slow*: `latencyMs` is above `OBS_SLOW_MS` (env, default 20000).
- One shared pure function `answerFlags(message, mode)` with unit tests.

### Chat UI

- Each finished assistant message (not streaming, not errored) shows 👍/👎
  icon buttons next to its existing actions. Clicking 👎 opens a small
  optional comment box. Clicking the same rating again removes it.
- The rating belongs to the viewing user. Shared, read-only chat pages show no
  buttons.
- API: `PUT /api/messages/:id/feedback {rating, comment?}` and
  `DELETE /api/messages/:id/feedback`. The message must belong to a chat the
  user owns.

### Admin console: new "Observability" nav section

Pages go under `/admin/observability/*`, listed between Manage and System.

1. **Usage** (`/admin/observability`)
   - Range picker: 24 h / 7 d / 30 d.
   - Stat tiles: answers, tokens in/out, p50/p95 latency, p95 time to first
     token, error %, 👍/👎 ratio.
   - Charts using the existing chart component: answers and tokens per day,
     p95 latency per day.
   - Tables: by model (answers, tokens, p95 latency, error %, 👎 count) and
     the top 20 users by tokens.
   - An ingestion card from the existing ingestion-jobs data, hidden when it
     is unavailable.
   - Percentiles: compute them in the app from the latency values in range,
     because SQLite has no percentile function. Cap the computation at the
     most recent 50k answers and say so in the UI if the cap is hit.
2. **Requests** (`/admin/observability/requests`)
   - A paged table (50 per page, cursor) of assistant messages, newest first.
   - Columns: time, user, model, tokens in/out, latency, TTFT, flags, rating.
   - Filters: model, user, flag, rating, range.
   - The list shows no message text, only metadata.
   - Clicking a row opens a detail drawer with the question (the preceding
     user message), the answer, sources, the timing bar (TTFT vs total), the
     tokens, the feedback and comment, and a link to the chat for its owner.
   - Opening the detail writes an audit event, `observability.message_viewed`,
     with actor and message id.
3. **Feedback** (`/admin/observability/feedback`)
   - Requests pre-filtered to 👎 or any flag, sorted by newest, with the
     comment shown inline. The same drawer opens from here.

Admin APIs: `GET /api/admin/observability/usage?range=`,
`GET /api/admin/observability/requests?…`,
`GET /api/admin/observability/requests/:id`. All use the existing admin guard
and zod validation.

### Errors and empty states

- Missing usage shows "—". Tiles say "n of m answers reported tokens" when
  coverage is partial.
- With no data in range, each page shows a one-line empty state.
- Metric persistence happens inside the existing finalize write. If that write
  fails today the turn fails today, so there is no new failure mode.

### Testing

- Unit tests:
  - the provider parses `usage` and handles the `include_usage` 400 fallback;
  - `answerFlags`;
  - percentile and aggregate helpers;
  - feedback service ownership rules.
- Route tests: feedback auth (owner, other user, shared page), admin routes
  (401 without login, 403 for non-admins, 200 for admins), and the audit write
  on detail view.
- Update the `smoke-test` checks: answer with the mock model, then rate it,
  and see it in Requests and Feedback. The mock sends a `usage` frame.

## Calls made by Claude (user may override)

- Base on `v3`, independent of the #16 OTel branch.
- Metrics live on `Message` rather than a separate table. Only the latest
  generation is tracked.
- Flags are computed, not stored. The slow threshold comes from `OBS_SLOW_MS`.
- Admins can read answer content in the detail drawer, and every view is
  audited.
- Feedback is per user, and regenerate/edit clears it.
- No cost, no LLM-as-judge, no RAG stage timings in v1.

## Left to the builder

- Exact component structure, query shapes and pagination cursor format.
- Chart styling within the enterprise UI style.
- Whether the comment box is a popover or inline.
