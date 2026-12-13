# In-app LLM Observability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Usage metrics, a request explorer and thumbs feedback with automatic flags, inside the web admin console, with no extra services.

**Architecture:** The web chat route measures timings and reads provider-reported token usage. It stores them on the assistant `Message` row inside the existing finalize write. A new `MessageFeedback` table holds 👍/👎. An observability service aggregates in app code, so the same code works on SQLite and PostgreSQL, and serves three admin pages under `/admin/observability`. Flags are computed when read.

**Tech Stack:** Next.js (app router), Prisma (SQLite/PostgreSQL via `db push`), zod, TanStack Query, Vitest, Tailwind with the existing `components/ui` kit.

**Spec:** `docs/superpowers/specs/2026-12-07-in-app-observability-design.md`

All paths below are relative to `web/` unless they start with `docs/` or `.claude/`.

## Global Constraints

- Works with no Grafana, OTel or Docker services. Nothing in this plan imports `@opentelemetry/*`.
- Missing usage is `null` and displays as "—", never 0.
- Slow threshold: env `OBS_SLOW_MS`, integer > 0, default `20000`.
- Feedback comment: trimmed, max 1000 chars, optional. Rating: `'up' | 'down'`.
- Usage ranges: `'24h' | '7d' | '30d'`. Aggregation cap: the most recent `50_000` assistant messages in range. The UI says so when the cap is hit.
- Requests page size: `50`.
- Audit action for opening a request detail: `observability.message_viewed`, target `message:<id>`, no content in `detail`.
- Admin APIs use `requireAdmin()` and `withErrorHandling`. The feedback API uses `requireUser()` and chat ownership.
- UI: enterprise style. Neutral surfaces, one blue accent, no gradients or glows.
- Schema changes are additive only and applied with `npm run db:push`.

## Review Focus

1. **A backend that rejects `stream_options`** (older LM Studio and some proxies return 400). Chat must still work. The provider retries once without the field and remembers that for the base URL. Pinned in Task 2.
2. **Usage arriving in a chunk with empty `choices`** (OpenAI sends `{"choices":[],"usage":{…}}` after the last delta). This must be captured, and must not be treated as a malformed frame or a cut-off. Pinned in Task 2.
3. **Regenerating a rated answer.** The old 👍/👎 and metrics must not stick to the new answer. Pinned in Task 3.
4. **A user rating a message in someone else's chat, or a user message.** The API returns 404 and nothing is written. Pinned in Task 5.
5. **Cancelled or failed answers in percentiles.** Rows with `latencyMs = null` (older rows, written before this feature) must be skipped, not counted as 0. Pinned in Task 4 (`percentile`) and Task 6 (`getUsage`).

---

### Task 1: Schema and settings

**Files:**
- Modify: `prisma/schema.prisma` (`Message` model, new `MessageFeedback`, `User` relation)
- Modify: `src/lib/env.ts` (add `OBS_SLOW_MS`), `.env.example` (document it)

**Interfaces:**
- Produces:
  - `Message.promptTokens Int?`, `completionTokens Int?`, `latencyMs Int?`, `firstTokenMs Int?`
  - `Message.feedback MessageFeedback[]`, plus `@@index([role, createdAt])`
  - `model MessageFeedback { id String @id @default(cuid()); messageId String; userId String; rating String; comment String?; createdAt DateTime @default(now()); updatedAt DateTime @updatedAt; message Message @relation(onDelete: Cascade); user User @relation(onDelete: Cascade); @@unique([messageId, userId]); @@index([rating, createdAt]) }`
  - `getEnv().OBS_SLOW_MS: number`

- [ ] **Step 1:** Edit the schema as above. Doc-comment each new field (follow the file's `///` style). The metric fields describe the latest generation only.
- [ ] **Step 2:** Add `OBS_SLOW_MS: z.coerce.number().int().positive().default(20_000)` to `serverSchema`, and a commented line in `.env.example`.
- [ ] **Step 3:** Run `npx prisma validate && npm run db:push && npm run typecheck`. Expected: all succeed, and push reports no data loss.
- [ ] **Step 4:** Commit: `feat(web): store answer metrics and feedback`.

---

### Task 2: Provider reports token usage

**Files:**
- Modify: `src/lib/llm/types.ts`, `src/lib/llm/openai-compatible.ts`
- Test: `src/lib/llm/openai-compatible.test.ts`

**Interfaces:**
- Produces: `export interface TokenUsage { promptTokens: number | null; completionTokens: number | null }`, and `CompletionRequest.onUsage?: (usage: TokenUsage) => void`.

- [ ] **Step 1: Write failing tests** in the existing file's style (mocked `fetch` returning SSE bodies):
  - `it('sends stream_options.include_usage')`: the parsed request body has `stream_options` equal to `{ include_usage: true }`.
  - `it('reports usage from a final chunk with empty choices')`: frames are `delta "Hi"`, then `{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}`, then `[DONE]`. Expect yielded text `['Hi']` and `onUsage` called once with `{ promptTokens: 12, completionTokens: 3 }`.
  - `it('reports usage alongside citations')`: a core-api-shaped final chunk with `finish_reason:"stop"`, `usage` and `citations`. Expect both `onSources` and `onUsage` to be called.
  - `it('ignores negative, fractional or non-numeric counts')`: `prompt_tokens: -1, completion_tokens: 2.5` calls `onUsage` with `{ promptTokens: null, completionTokens: null }`, and a usage object with neither key valid is not reported at all.
  - `it('retries once without stream_options when the backend returns 400')`: the first fetch returns 400 and the second returns a normal stream. Expect 2 fetch calls, the second body without `stream_options`, and the text to stream. A second `streamCompletion` on the same provider instance makes exactly 1 fetch, without `stream_options`.
  - `it('does not retry a 400 that happens without stream_options')`: throws `ProviderError` after one call.
- [ ] **Step 2:** Run `npx vitest run src/lib/llm/openai-compatible.test.ts`. Expected: the new tests fail.
- [ ] **Step 3: Implement.**
  - Add `usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }` to `ChatCompletionChunk`.
  - A count is valid when `Number.isInteger(v) && v >= 0`. Call `onUsage` once per chunk that has at least one valid count.
  - Keep a private instance field `usageUnsupported = false`. A 400 response while `stream_options` was sent sets it and retries once. Check the status before `request()` throws, for example by passing `allow400: true` and inspecting `response.status`.
  - Don't change the existing cut-off rule: no `[DONE]` still throws.
- [ ] **Step 4:** Run the test file. Expected: PASS, including the existing tests.
- [ ] **Step 5:** Commit: `feat(web): read provider-reported token usage from the stream`.

---

### Task 3: Persist metrics, reset them on regenerate

**Files:**
- Modify: `src/app/api/chat/route.ts`, `src/server/services/chat-service.ts` (`finalizeAssistantMessage`, regenerate branch of `prepareTurn`)
- Test: `src/server/services/chat-metrics.test.ts` (new, real SQLite, same setup as `chat-concurrency.test.ts`)

**Interfaces:**
- Consumes: `TokenUsage`, `onUsage` (Task 2).
- Produces: `export interface AnswerMetrics { promptTokens: number | null; completionTokens: number | null; latencyMs: number; firstTokenMs: number | null }`, and `finalizeAssistantMessage(params: { …existing; metrics?: AnswerMetrics })`.

- [ ] **Step 1: Write failing tests:**
  - `it('stores metrics on finalize')`: after `prepareTurn` and `finalizeAssistantMessage({…, metrics: { promptTokens: 10, completionTokens: 5, latencyMs: 1234, firstTokenMs: 200 }})`, the row has exactly those four values.
  - `it('stores null tokens when usage was not reported')`.
  - `it('regenerate clears metrics and feedback of the replaced answer')`: finalize with metrics, insert `MessageFeedback { rating: 'down' }` for the owner, then `prepareTurn({ intent: 'regenerate', targetMessageId })`. Expect the four metric fields to be `null` and zero feedback rows for that message.
  - `it('edit removes later answers together with their feedback')`: cascade check, so the feedback count is 0 after the edit.
- [ ] **Step 2:** Run `npx vitest run src/server/services/chat-metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Regenerate: add the four metric fields as `null` to the existing `tx.message.update` data, and run `tx.messageFeedback.deleteMany({ where: { messageId: target.id } })` in the same transaction.
  - Finalize: write `metrics` fields when they are given.
  - Route:
    - take `startedAt = performance.now()` just before `streamCompletion`;
    - set `firstTokenAt` on the first non-empty delta;
    - collect usage through `onUsage` (last call wins);
    - pass `metrics` with `latencyMs = Math.round(end - startedAt)` and `firstTokenMs` rounded or `null`.
  - Record metrics for failed and cancelled turns too, because the flags depend on them.
- [ ] **Step 4:** Run the new test file and `npx vitest run src/server/services`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): record latency, time to first token and tokens per answer`.

---

### Task 4: Flags and statistics helpers

**Files:**
- Create: `src/lib/observability/flags.ts`, `src/lib/observability/stats.ts`
- Test: `src/lib/observability/flags.test.ts`, `src/lib/observability/stats.test.ts`

**Interfaces:**
- Produces:
  - `export type AnswerFlag = 'error' | 'cut_off' | 'no_sources' | 'no_citations' | 'slow'`
  - `export const FLAG_LABELS: Record<AnswerFlag, string>`: `error` "Error", `cut_off` "Cut off", `no_sources` "No sources", `no_citations` "No citations", `slow` "Slow".
  - `export interface FlagInput { error: string | null; truncated: boolean; sourceCount: number; content: string; latencyMs: number | null }`
  - `export function answerFlags(input: FlagInput, opts: { coreApi: boolean; slowMs: number }): AnswerFlag[]` (order as in the type)
  - `export function percentile(values: number[], p: number): number | null` (nearest-rank, `p` in 0–100)
  - `export function hasCitation(content: string): boolean` (matches `/\[\d+\]/`)

- [ ] **Step 1: Write failing tests:**
  - `error` set gives `['error']` and never `cut_off`.
  - `truncated` without error gives `['cut_off']`.
  - `coreApi: true` with `sourceCount 0` gives `no_sources`. With `coreApi: false` it doesn't.
  - `sourceCount 3` with content lacking `[n]` gives `no_citations`. Content `"see [2]"` gives none.
  - `latencyMs 20001` with `slowMs 20000` gives `slow`. `20000` doesn't. `null` doesn't.
  - Combined: error + slow gives `['error', 'slow']`.
  - `percentile([], 95) === null`.
  - `percentile([5], 50) === 5`.
  - `percentile([1..100], 95) === 95`.
  - `percentile([1..100], 50) === 50`.
  - The input array is not mutated.
- [ ] **Step 2:** Run `npx vitest run src/lib/observability`. Expected: FAIL.
- [ ] **Step 3:** Implement both modules as pure functions with no imports from `server/`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): answer flags and percentile helpers`.

---

### Task 5: Feedback API and chat DTO

**Files:**
- Create: `src/lib/validations/feedback.ts`, `src/server/services/feedback-service.ts`, `src/app/api/messages/[messageId]/feedback/route.ts`
- Modify: `src/types/chat.ts` (`ChatMessage.feedback`), `src/server/mappers.ts` (`toMessageDTO`), `src/server/services/chat-service.ts` (`messageInclude` adds `feedback: { select: { rating: true, comment: true } }`)
- Test: `src/server/services/feedback-service.test.ts` (real SQLite), `src/app/api/messages/feedback-route.test.ts` (mocked service, `requireUser`)

**Interfaces:**
- Produces:
  - `feedbackSchema = z.object({ rating: z.enum(['up','down']), comment: z.string().trim().max(1000).optional() })`
  - `export type FeedbackRating = 'up' | 'down'`, and `ChatMessage.feedback: { rating: FeedbackRating; comment: string | null } | null`
  - `setFeedback(userId: string, messageId: string, input: z.infer<typeof feedbackSchema>): Promise<{ rating: FeedbackRating; comment: string | null }>`
  - `clearFeedback(userId: string, messageId: string): Promise<void>`
  - `PUT /api/messages/:messageId/feedback` returns `200 { data: {rating, comment} }`. `DELETE` returns `204`.

- [ ] **Step 1: Write failing tests:**
  - Service: setting `up` then `down` upserts to a single row with `rating 'down'`.
  - Service: an empty or whitespace comment is stored as `null`.
  - Service: a message in another user's chat throws `not_found`, and no row is written.
  - Service: a `role: 'user'` message throws `not_found`.
  - Service: `clearFeedback` on a message with no feedback resolves without error.
  - Route: 401 without a session.
  - Route: 400 for `rating: 'meh'`.
  - Route: 400 for a 1001-character comment.
  - Route: 200 shape on success.
  - Mapper: `toMessageDTO` returns `feedback: null` when there are no rows, and the first row's rating and comment otherwise.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Ownership check: `db.message.findFirst({ where: { id, role: 'assistant', chat: { userId } } })`.
  - Write with `upsert` on `messageId_userId`.
  - The route uses `requireUser`, `parseBody` and `withErrorHandling`.
  - Apply the existing `RATE_LIMITS` pattern only if a suitable bucket exists. Otherwise none.
- [ ] **Step 4:** Run the tests and `npm run typecheck`. Expected: PASS. Fix any existing test fixtures that build `ChatMessage` objects by adding `feedback: null`.
- [ ] **Step 5:** Commit: `feat(web): thumbs up/down feedback API`.

---

### Task 6: Admin observability service and API

**Files:**
- Create: `src/types/observability.ts`, `src/server/services/observability-service.ts`, `src/app/api/admin/observability/usage/route.ts`, `src/app/api/admin/observability/requests/route.ts`, `src/app/api/admin/observability/requests/[id]/route.ts`, `src/lib/validations/observability.ts`
- Modify: `src/server/audit.ts` (add `'observability.message_viewed'` to `AUDIT_ACTIONS`), `src/components/admin/audit-panel.tsx` (add the filter option "Observability" for prefix `observability.`, if the filters are a hard-coded list), `src/server/admin-routes.test.ts` (mock `@/server/services/observability-service`)
- Test: `src/server/services/observability-service.test.ts` (real SQLite)

**Interfaces:**
- Consumes: `answerFlags`, `percentile`, `hasCitation` (Task 4), `recordAudit`/`Actor` (existing), `getEnv().OBS_SLOW_MS`, and `Boolean(getEnv().CORE_API_URL)` as `coreApi`.
- Produces (in `src/types/observability.ts`):
  - `type ObsRange = '24h' | '7d' | '30d'`
  - `interface ObsUsage { range; answers: number; capped: boolean; tokens: { prompt: number; completion: number; reported: number }; latency: { p50: number|null; p95: number|null }; firstToken: { p95: number|null }; errorRate: number|null; feedback: { up: number; down: number }; days: { date: string; answers: number; tokens: number; p95LatencyMs: number|null }[]; models: { model: string; answers: number; tokens: number; p95LatencyMs: number|null; errorRate: number|null; down: number }[]; users: { userId: string; name: string|null; email: string; answers: number; tokens: number }[] }`
  - `interface RequestRow { id; createdAt; chatId; user: { id; name: string|null; email }; model: string|null; promptTokens; completionTokens; latencyMs; firstTokenMs; flags: AnswerFlag[]; rating: FeedbackRating|null }`
  - `interface RequestPage { rows: RequestRow[]; nextCursor: string|null }`
  - `interface RequestDetail extends RequestRow { question: string|null; answer: string; sources: MessageSource[]; comment: string|null }`
  - `interface RequestFilter { range: ObsRange; model?: string; userId?: string; flag?: AnswerFlag; rating?: FeedbackRating; review?: boolean; cursor?: string }`
- Service:
  - `getUsage(range: ObsRange): Promise<ObsUsage>`
  - `listRequests(filter: RequestFilter): Promise<RequestPage>`
  - `getRequest(actor: Actor, id: string): Promise<RequestDetail>`
- Routes: `GET …/usage?range=`, `GET …/requests?range&model&userId&flag&rating&review&cursor`, `GET …/requests/:id`, each returning `{ data }`. `listRequests` selects no `content` except what flag computation needs (`content` for `hasCitation`), and never returns it.

- [ ] **Step 1: Write failing service tests.** Seed 2 users, 2 models and about 12 assistant messages with varied metrics, errors, truncation, sources, feedback and `createdAt`:
  - `getUsage('7d')`:
    - counts only rows inside 7 days;
    - `tokens.reported` counts rows where either token count is non-null;
    - the p95 ignores null latencies;
    - `errorRate = errors / answers`;
    - per-model and per-day rows are correct;
    - users are sorted by tokens descending, max 20;
    - with 0 rows, `answers 0`, the percentiles and `errorRate` are `null`, and the arrays are empty.
  - `listRequests`:
    - newest first;
    - `{ flag: 'error' }` returns only errored rows;
    - `{ rating: 'down' }` works;
    - `{ review: true }` returns rows that are 👎 or have any flag, including a `no_citations` row;
    - paging: with 60 rows, the first page has 50 and a `nextCursor`, the second page has 10 and `null`, with no overlap;
    - the row objects have no `content`, `answer` or `question` keys.
  - `getRequest`:
    - returns the preceding user message as `question`;
    - writes exactly one `AuditEvent` with action `observability.message_viewed` and target `message:<id>`;
    - throws `not_found` for an unknown id or a user-role message, and writes no audit event.
- [ ] **Step 2:** Run `npx vitest run src/server/services/observability-service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Usage:**
    - one `findMany` of assistant messages with `createdAt >= since`, `orderBy createdAt desc`, `take 50_000`;
    - select the metric fields, `model`, `error`, `createdAt` and `chat.user`;
    - one `groupBy` on `MessageFeedback` by rating, joined by `message.createdAt` in range;
    - aggregate in memory;
    - day buckets are UTC `YYYY-MM-DD` for each day in range (24h gives 2 buckets);
    - `capped = rows.length === 50_000`.
  - **Requests:**
    - SQL-filter on range, model, `chat.userId`, rating (`feedback: { some: { rating } }`), and the SQL-expressible flags:
      - `error`: not null;
      - `cut_off`: truncated and error null;
      - `slow`: `latencyMs > OBS_SLOW_MS`;
      - `no_sources`: `sources: null`, core-api mode only (in other modes this filter returns an empty page).
    - `no_citations` and `review` need `hasCitation(content)`, so scan in batches of 200, ordered `createdAt desc, id desc`, filtering in app until 50 match or 1000 rows have been scanned. `nextCursor` is the id of the last scanned row, or `null` when the scan reaches the end.
    - Cursor paging uses Prisma `cursor: { id }, skip: 1`.
  - **Detail:**
    - `findFirst` the assistant message with chat user and feedback;
    - the question is the user message with the highest `position` below it in the same chat;
    - `recordAudit(actor, { action: 'observability.message_viewed', target: \`message:${id}\` })` after a successful read.
  - **Routes:** zod-validate the query (`range` defaults to `7d`; `cursor` matches `/^[a-z0-9]{10,40}$/`; `review` is `'1'|'true'`), call `requireAdmin()`, and pass the admin as `Actor` to `getRequest`.
- [ ] **Step 4:** Run the service tests and `npx vitest run src/server/admin-routes.test.ts`. Expected: PASS. The glob in `admin-routes.test.ts` picks up the three new routes, and they refuse non-admins.
- [ ] **Step 5:** Commit: `feat(web): admin observability API for usage, requests and feedback review`.

---

### Task 7: 👍/👎 in chat

**Files:**
- Modify: `src/lib/api-client.ts` (`api.messages.setFeedback(messageId, input)`, `api.messages.clearFeedback(messageId)`), `src/components/chat/message-item.tsx`
- Create: `src/hooks/use-message-feedback.ts`, `src/components/chat/message-feedback.tsx`
- Test: `src/components/chat/message-feedback.test.tsx`

**Interfaces:**
- Consumes: the Task 5 API and `ChatMessage.feedback`.
- Produces: `useMessageFeedback(chatId: string)` returning a mutation `{ messageId, rating: FeedbackRating | null, comment?: string }`. `rating: null` deletes. The mutation optimistically updates `queryKeys.chat(chatId)` and rolls back with `toast.error('Could not save feedback')`.
- Component: `MessageFeedback({ message, chatId }: { message: ChatMessage; chatId: string })`.

- [ ] **Step 1: Write failing component tests** (Testing Library, mocked hook):
  - The component renders buttons labelled "Good response" and "Bad response", with `aria-pressed` reflecting `message.feedback`.
  - Clicking "Good response" calls the mutation with `{ rating: 'up' }`.
  - Clicking the already-pressed button calls it with `{ rating: null }`.
  - Clicking "Bad response" reveals a textarea labelled "What went wrong? (optional)" and a "Send" button. Sending calls the mutation with `{ rating: 'down', comment }`. "Skip" sends without a comment.
- [ ] **Step 2:** Run `npx vitest run src/components/chat/message-feedback.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Render `MessageFeedback` in `MessageItem`'s assistant action row, using `ThumbsUp`/`ThumbsDown` from lucide and the existing `ActionButton` look.
  - Show it only when the message is an assistant message, the item is not `readOnly`, it's not streaming, `message.error` is null and `content` is non-empty.
  - Put the comment box inline below the actions.
- [ ] **Step 4:** Run the test file, `npx vitest run src/components/chat` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): rate answers with thumbs up or down`.

---

### Task 8: Admin Observability pages

**Files:**
- Modify:
  - `src/lib/constants.ts`: `ROUTES.adminObservability = '/admin/observability'`, `adminObsRequests = '/admin/observability/requests'`, `adminObsFeedback = '/admin/observability/feedback'`
  - `src/components/admin/admin-nav.tsx`: a new section, `label: 'Observability'`, between Manage and System, with items Usage (`BarChart3`), Requests (`ListTree`) and Feedback (`ThumbsDown`). `currentAdminItem` picks the longest matching href.
  - `src/lib/api-client.ts` and `src/hooks/use-admin.ts`: `useObsUsage(range)`, `useObsRequests(filter)` (infinite query on `nextCursor`), `useObsRequest(id | null)`
- Create:
  - `src/app/(admin)/admin/observability/page.tsx`, `…/requests/page.tsx`, `…/feedback/page.tsx`
  - `src/components/admin/observability/usage-panel.tsx`
  - `src/components/admin/observability/requests-panel.tsx` (prop `review?: boolean`)
  - `src/components/admin/observability/request-sheet.tsx` (uses `components/ui/sheet`)
  - `src/components/admin/observability/format.ts`: `formatMs(ms: number | null): string` ("—", "850 ms", "1.2 s"), `formatTokens(n: number | null): string` ("—", "1,234", "12.3k")
- Test: `src/components/admin/admin-nav.test.ts` (or extend the existing one), `src/components/admin/observability/format.test.ts`, `src/components/admin/observability/requests-panel.test.tsx`

**Interfaces:**
- Consumes: the Task 6 types and APIs, `FLAG_LABELS`, the existing `PageHeader`, `Panel`, `ActivityChart` (adapt via a `{ date, count }` mapping if its props allow, otherwise a small bar chart in the same style), and the existing `useIngestionJobs`.

- [ ] **Step 1: Write failing tests:**
  - `currentAdminItem('/admin/observability/requests').label === 'Requests'`.
  - `currentAdminItem('/admin/observability').label === 'Usage'`.
  - `currentAdminItem('/admin/users/x').label === 'Users'`.
  - `formatMs(null) === '—'`, `formatMs(850) === '850 ms'`, `formatMs(1234) === '1.2 s'`.
  - `formatTokens(12345) === '12.3k'`.
  - `RequestsPanel` with mocked hook data renders one row per item, flag badges using `FLAG_LABELS`, and "—" for null tokens. Clicking a row calls `useObsRequest` with that id. `review` passes `review: true` into the filter.
- [ ] **Step 2:** Run those tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Usage page:**
    - range toggle (24 h / 7 d / 30 d, default 7 d);
    - stat tiles in the Overview tile style: Answers, Tokens in / out (with "n of m reported" when `reported < answers`), p50 / p95 latency, p95 first token, Error rate, 👍 / 👎;
    - charts: answers per day, and p95 latency per day;
    - by-model and top-users tables;
    - an ingestion card summarising `useIngestionJobs()` (indexed, failed, median time), hidden on error or empty;
    - a one-line notice when `capped` is true.
  - **Requests page:**
    - filters (range, model from the usage models list, flag, rating);
    - a table with columns Time, User, Model, Tokens in/out, Latency, First token, Flags, Rating;
    - a "Load more" button;
    - a row click opens `RequestSheet` with the question, answer (plain text, preserving line breaks), numbered sources, a timing bar (first token vs total), tokens, rating and comment.
  - **Feedback page:** `RequestsPanel review` with the description "Answers rated 👎 or flagged automatically."
  - Every list page has an empty state line.
- [ ] **Step 4:** Run `npx vitest run src/components/admin` and `npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): Observability section in the admin console`.

---

### Task 9: End-to-end verification and docs

**Files:**
- Modify: `.claude/skills/smoke-test/SKILL.md` (the mock sends a `usage` frame; new checks), `docs/usage.md` (a short "Observability in the admin console" section, including `OBS_SLOW_MS`)

- [ ] **Step 1:** Update the smoke-test skill.
  - The mock's final SSE frame adds `"usage":{"prompt_tokens":11,"completion_tokens":7}`.
  - Add checks:
    - after a send, `GET /api/admin/observability/requests` lists the answer with tokens 11/7 and non-null latency;
    - `PUT /api/messages/:id/feedback {"rating":"down","comment":"wrong"}` returns 200;
    - the Feedback (`review=1`) list includes it;
    - `GET …/requests/:id` writes an `observability.message_viewed` audit entry;
    - a non-admin gets 403 on all three admin routes.
- [ ] **Step 2:** Run the full gate with `npm run typecheck && npm run lint && npm test && npm run build`. Expected: all pass.
- [ ] **Step 3:** Follow the updated smoke-test skill against `npm run start` with the mock model, and capture screenshots of Usage, Requests (sheet open) and Feedback. Expected: every check in the table passes and the screenshots show non-empty data.
- [ ] **Step 4:** Add the docs section.
- [ ] **Step 5:** Commit: `docs: in-app observability and smoke checks`.
