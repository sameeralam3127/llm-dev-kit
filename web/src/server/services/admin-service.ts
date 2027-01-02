import 'server-only'

import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { backendOptions, getChatProvider } from '@/lib/llm'
import { asRole, type Role } from '@/lib/roles'
import { isServiceErrorCode, serviceErrorMessage } from '@/lib/service-errors'
import { sanitizeDocumentFilename } from '@/lib/validations/documents'
import { type Actor, recordAudit } from '@/server/audit'
import {
  getEffectiveRateLimits,
  RATE_LIMITS,
  type RateLimitBucket,
  saveRateLimitOverrides,
} from '@/server/rate-limit'
import { plural } from '@/lib/utils'
import {
  type CoreCaller,
  listDocumentChunks,
  listTeamDocuments,
  openDocumentEventsStream,
  removeTeamDocument,
  uploadTeamDocument,
} from '@/server/core-api/documents'
import type { DocumentChunker, DocumentChunksPageDTO } from '@/types/documents'
import { listCorePlugins } from '@/server/core-api/plugins'
import { mergePluginSettings } from '@/server/services/plugin-settings-service'
import { ApiError, notFound } from '@/server/http'
import { getSsoProviders } from '@/server/identity/sso-providers'
import { mintAccessToken } from '@/server/identity/tokens'
import { internalTraceHeaders, observabilityState } from '@/server/observability'
import { retentionPolicy } from '@/server/retention'
import type {
  ActivityDay,
  AdminApiKey,
  AdminConfig,
  AdminHealth,
  AdminOverview,
  AdminPlugin,
  AdminUsageRow,
  AdminUser,
  DocumentStats,
  HealthCheck,
  IngestionJobDTO,
  PluginInventory,
  StoreStatus,
  TeamDocumentDTO,
  UploadResult,
} from '@/types/admin'

const CHECK_TIMEOUT_MS = 3_000
/** Indexing embeds every chunk, one at a time on a CPU-only host; allow for it. */
const UPLOAD_TIMEOUT_MS = 15 * 60_000
const ACTIVITY_DAYS = 14
const DAY_MS = 86_400_000

export async function listUsers(): Promise<AdminUser[]> {
  const rows = await db.user.findMany({
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      passwordHash: true,
      createdAt: true,
      accounts: { select: { provider: true } },
      _count: { select: { chats: true, apiKeys: { where: { revokedAt: null } } } },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    role: asRole(row.role),
    signIn: [...(row.passwordHash ? ['password'] : []), ...row.accounts.map((a) => a.provider)],
    createdAt: row.createdAt.toISOString(),
    chatCount: row._count.chats,
    apiKeyCount: row._count.apiKeys,
  }))
}

/**
 * Change a user's role. The instance always keeps at least one admin, so the
 * last one cannot be demoted, not even by themselves. Tokens already issued
 * keep their old role for at most five minutes; API keys follow at once.
 */
export async function setUserRole(actor: Actor, userId: string, role: Role): Promise<AdminUser> {
  await db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({
      where: { id: userId },
      select: { role: true, email: true },
    })
    if (!target) throw notFound('User')

    if (asRole(target.role) === 'admin' && role !== 'admin') {
      const admins = await tx.user.count({ where: { role: 'admin' } })
      if (admins <= 1) {
        throw new ApiError('conflict', 'There must be at least one admin; promote someone else first')
      }
    }
    await tx.user.update({ where: { id: userId }, data: { role } })

    // Committed with the change itself: no role change without its entry.
    const from = asRole(target.role)
    if (from !== role) {
      await recordAudit(
        actor,
        {
          action: 'user.role_changed',
          target: `user:${userId}`,
          detail: { email: target.email, from, to: role },
        },
        tx,
      )
    }
  })

  const updated = (await listUsers()).find((user) => user.id === userId)
  if (!updated) throw notFound('User')
  return updated
}

async function probe(url: string, init: RequestInit = {}): Promise<Response | null> {
  try {
    return await fetch(url, {
      ...init,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
  } catch {
    return null
  }
}

async function observabilityCheck(): Promise<HealthCheck> {
  const { enabled, health } = observabilityState()
  if (!enabled) return { name: 'Observability', status: 'off', detail: 'Web OTLP export is disabled' }
  if (!health) return { name: 'Observability', status: 'degraded', detail: 'OTLP configured. Collector readiness is unverified.' }
  return reachable('OpenTelemetry Collector', await probe(health, { redirect: 'error' }), 'Readiness endpoint responding')
}

/** What the admin page shows: each service's state and a few totals. */
export async function getHealth(adminId: string): Promise<AdminHealth> {
  const env = getEnv()
  if (env.CORE_API_URL) return getCoreHealth(adminId, env.CORE_API_URL)
  const { token } = await mintAccessToken(adminId)
  const asAdmin = { headers: { Authorization: `Bearer ${token}` } }

  const [rag, llm, docs, cache, ssoChecks, counts, newestKey, observability] = await Promise.all([
    probe(`${env.RAG_SERVICE_URL}/health`),
    probe(`${env.LLM_SERVICE_URL}/health`),
    probe(`${env.RAG_SERVICE_URL}/documents/stats`, asAdmin),
    probe(`${env.RAG_SERVICE_URL}/cache/stats`, asAdmin),
    ssoHealthChecks(),
    instanceCounts(),
    db.signingKey.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    observabilityCheck(),
  ])

  const [llmBody, docsBody, cacheBody] = await Promise.all([json(llm), json(docs), json(cache)])
  const [users, chats, apiKeys] = counts

  const checks: HealthCheck[] = [
    { name: 'Web app', status: 'ok', detail: 'Serving this page; database reachable' },
    reachable('RAG service', rag, 'Answering'),
    observability,
    !llm
      ? { name: 'Model service', status: 'down', detail: 'Unreachable' }
      : llmBody?.['offline_ready'] === true
        ? { name: 'Model service', status: 'ok', detail: 'Ollama reachable; local models ready' }
        : {
            name: 'Model service',
            status: llm.ok ? 'degraded' : 'down',
            detail: 'Ollama unreachable, a model is missing, or a default model runs off this machine',
          },
    !docsBody
      ? { name: 'Document index', status: 'down', detail: unreadable(docs) }
      : docsBody['status'] === 'connected'
        ? { name: 'Document index', status: 'ok', detail: `${plural(Number(docsBody['document_count']), 'chunk')} indexed` }
        : { name: 'Document index', status: 'down', detail: 'Vector store unreachable' },
    !cacheBody
      ? { name: 'Answer cache', status: 'down', detail: unreadable(cache) }
      : cacheBody['status'] === 'connected'
        ? { name: 'Answer cache', status: 'ok', detail: `${plural(Number(cacheBody['keys'] ?? 0), 'cached answer')}` }
        : { name: 'Answer cache', status: 'degraded', detail: 'Redis unreachable; answers are not cached' },
    ...(ssoChecks.length
      ? ssoChecks
      : [{ name: 'Single sign-on', status: 'off' as const, detail: 'Not configured' }]),
    signingKeyCheck(newestKey?.createdAt ?? null),
  ]

  return {
    checkedAt: new Date().toISOString(),
    checks,
    counts: {
      users,
      chats,
      apiKeys,
      indexedChunks:
        typeof docsBody?.['document_count'] === 'number' ? docsBody['document_count'] : null,
    },
  }
}

/**
 * The lite profile: core-api answers instead of the rag-service and the
 * model service, so the page asks it. model-gateway and Ollama sit on
 * core-api's internal network, out of the web app's reach, so the model
 * check is core-api listing models through them, as the admin.
 */
async function getCoreHealth(adminId: string, coreApiUrl: string): Promise<AdminHealth> {
  const [core, workspace, ssoChecks, counts, newestKey, observability] = await Promise.all([
    probe(`${coreApiUrl.replace(/\/$/, '')}/health`, { headers: internalTraceHeaders(), redirect: 'error' }),
    teamCaller(adminId).catch(() => null),
    ssoHealthChecks(),
    instanceCounts(),
    db.signingKey.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    observabilityCheck(),
  ])
  const [coreBody, models, documents] = await Promise.all([
    json(core),
    workspace
      ? backendOptions(adminId)
          .then((options) =>
            getChatProvider().listModels({ ...options, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }),
          )
          .catch(() => null)
      : Promise.resolve(null),
    workspace
      ? listTeamDocuments({ ...workspace, timeoutMs: CHECK_TIMEOUT_MS }).catch(() => null)
      : Promise.resolve(null),
  ])
  const [users, chats, apiKeys] = counts

  const checks: HealthCheck[] = [
    { name: 'Web app', status: 'ok', detail: 'Serving this page; database reachable' },
    reachable('core-api', core, 'Answering'),
    observability,
    coreModelsCheck(models, workspace !== null, coreBody),
    documentIndexCheck(documents, workspace !== null),
    { name: 'Answer cache', status: 'off', detail: 'core-api keeps no answer cache' },
    ...(ssoChecks.length
      ? ssoChecks
      : [{ name: 'Single sign-on', status: 'off' as const, detail: 'Not configured' }]),
    signingKeyCheck(newestKey?.createdAt ?? null),
  ]

  return {
    checkedAt: new Date().toISOString(),
    checks,
    counts: { users, chats, apiKeys, indexedChunks: documents ? readyChunks(documents) : null },
  }
}

/**
 * Surface model-gateway's `sovereign_mode` and `offline_ready` flags when
 * core-api includes them in its `/health` payload.
 */
function coreModelsCheck(
  models: { length: number } | null,
  acting: boolean,
  coreBody: Record<string, unknown> | null,
): HealthCheck {
  if (!models) {
    return {
      name: 'Models',
      status: 'down',
      detail: acting
        ? 'core-api could not list models: model-gateway or Ollama unreachable'
        : 'Not checked: core-api refused the web app',
    }
  }
  const base = `${plural(models.length, 'model')} through model-gateway`
  const sovereignMode =
    typeof coreBody?.['sovereign_mode'] === 'boolean' ? coreBody['sovereign_mode'] : null
  const offlineReady =
    typeof coreBody?.['offline_ready'] === 'boolean' ? coreBody['offline_ready'] : null
  const notes: string[] = []
  if (sovereignMode === true) notes.push('sovereign mode on')
  if (sovereignMode === false) notes.push('sovereign mode off')
  if (offlineReady === true) notes.push('offline ready')
  if (offlineReady === false) notes.push('not offline ready')
  return {
    name: 'Models',
    status: offlineReady === false ? 'degraded' : 'ok',
    detail: notes.length ? `${base}; ${notes.join(', ')}` : base,
  }
}

/** What answers can draw on now: chunks of a failed or unfinished document are not searched. */
function readyChunks(documents: TeamDocumentDTO[]): number {
  return documents.filter((d) => d.status === 'ready').reduce((sum, d) => sum + d.chunks, 0)
}

function documentIndexCheck(documents: TeamDocumentDTO[] | null, acting: boolean): HealthCheck {
  const name = 'Document index'
  if (!acting) {
    return { name, status: 'down', detail: 'core-api refused the web app; check WEB_SERVICE_TOKEN' }
  }
  if (!documents) return { name, status: 'down', detail: 'core-api could not list documents' }
  const ready = documents.filter((d) => d.status === 'ready').length
  const failed = documents.filter((d) => d.status === 'failed').length
  const inFlight = documents.length - ready - failed
  const notes = [inFlight ? `${inFlight} indexing` : null, failed ? `${failed} failed` : null].filter(
    Boolean,
  )
  const detail = `${plural(readyChunks(documents), 'chunk')} from ${plural(ready, 'document')}`
  return {
    name,
    status: failed ? 'degraded' : 'ok',
    detail: notes.length ? `${detail}; ${notes.join(', ')}` : detail,
  }
}

async function ssoHealthChecks(): Promise<HealthCheck[]> {
  const ssoProviders = (await getSsoProviders()).filter((provider) => provider.issuer !== null)
  return Promise.all(
    ssoProviders.map(async ({ id, name, issuer, internalIssuer }) => {
      const url = (internalIssuer ?? issuer).replace(/\/$/, '')
      const response = await probe(`${url}/.well-known/openid-configuration`)
      const label = ssoProviders.length === 1 ? 'Single sign-on' : `${name} (${id})`
      return reachable(label, response, `${name} answering`)
    }),
  )
}

function instanceCounts(): Promise<[number, number, number]> {
  return Promise.all([
    db.user.count(),
    db.chat.count(),
    db.apiKey.count({ where: { revokedAt: null } }),
  ])
}

async function json(res: Response | null): Promise<Record<string, unknown> | null> {
  if (!res?.ok) return null
  return (await res.json().catch(() => null)) as Record<string, unknown> | null
}

function unreadable(res: Response | null): string {
  return res ? `Responded ${res.status}` : 'RAG service unreachable'
}

function reachable(name: string, res: Response | null, detail: string): HealthCheck {
  if (!res) return { name, status: 'down', detail: 'Unreachable' }
  if (!res.ok) return { name, status: 'down', detail: `Responded ${res.status}` }
  return { name, status: 'ok', detail }
}

const ROTATION_WARNING_DAYS = 35

function signingKeyCheck(createdAt: Date | null): HealthCheck {
  const name = 'Signing key'
  if (!createdAt) return { name, status: 'degraded', detail: 'None yet; one is made on first use' }
  const days = Math.floor((Date.now() - createdAt.getTime()) / 86_400_000)
  return days > ROTATION_WARNING_DAYS
    ? { name, status: 'degraded', detail: `${days} days old; rotation is overdue` }
    : { name, status: 'ok', detail: `${days} day${days === 1 ? '' : 's'} old; rotates every 30` }
}

// ---------------------------------------------------------------- overview

/** Totals, the last two weeks of activity and the newest accounts. */
export async function getOverview(): Promise<AdminOverview> {
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const since = new Date(today.getTime() - (ACTIVITY_DAYS - 1) * DAY_MS)

  const [users, admins, chats, messages, sharedChats, apiKeys, recent, questions, newChats, usage] =
    await Promise.all([
      db.user.count(),
      db.user.count({ where: { role: 'admin' } }),
      db.chat.count(),
      db.message.count(),
      db.chat.count({ where: { shareId: { not: null } } }),
      db.apiKey.count({ where: { revokedAt: null } }),
      db.user.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 5,
        select: { id: true, name: true, email: true, role: true, createdAt: true },
      }),
      // Two weeks of timestamps, bucketed below: one query each instead of a
      // count per day, and no SQL dialect-specific date functions.
      db.message.findMany({
        where: { role: 'user', createdAt: { gte: since } },
        select: { createdAt: true },
      }),
      db.chat.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
      usageByUserAndModel(),
    ])

  const activity: ActivityDay[] = Array.from({ length: ACTIVITY_DAYS }, (_, i) => ({
    date: new Date(since.getTime() + i * DAY_MS).toISOString().slice(0, 10),
    messages: 0,
    chats: 0,
  }))
  const dayOf = (at: Date) => Math.floor((at.getTime() - since.getTime()) / DAY_MS)
  for (const { createdAt } of questions) {
    const day = activity[dayOf(createdAt)]
    if (day) day.messages += 1
  }
  for (const { createdAt } of newChats) {
    const day = activity[dayOf(createdAt)]
    if (day) day.chats += 1
  }

  return {
    counts: { users, admins, chats, messages, sharedChats, apiKeys },
    activity,
    recentUsers: recent.map((user) => ({
      ...user,
      role: asRole(user.role),
      createdAt: user.createdAt.toISOString(),
    })),
    usage,
  }
}

/** Rows shown in the usage table: enough to spot heavy use, bounded for any instance size. */
export const USAGE_ROWS = 50

export interface UsageQueryRow {
  userId: string
  name: string | null
  email: string
  model: string
  /** SQLite returns numbers; Postgres returns bigints for COUNT. */
  chats: number | bigint
  messages: number | bigint
}

/** Shape the grouped rows for the API. */
export function toUsageRows(rows: UsageQueryRow[]): AdminUsageRow[] {
  return rows.map((row) => ({
    userId: row.userId,
    user: row.name ?? row.email,
    email: row.email,
    model: row.model,
    chats: Number(row.chats),
    messages: Number(row.messages),
  }))
}

/**
 * Chats and messages per user and model, grouped and sorted in the database,
 * so the cost does not grow with the number of chats held in memory.
 */
async function usageByUserAndModel(): Promise<AdminUsageRow[]> {
  const rows = await db.$queryRaw<UsageQueryRow[]>`
    SELECT c."userId" AS "userId", u."name" AS "name", u."email" AS "email",
           c."model" AS "model",
           COUNT(DISTINCT c."id") AS "chats", COUNT(m."id") AS "messages"
    FROM "Chat" c
    JOIN "User" u ON u."id" = c."userId"
    LEFT JOIN "Message" m ON m."chatId" = c."id"
    GROUP BY c."userId", u."name", u."email", c."model"
    ORDER BY "messages" DESC, u."email" ASC, c."model" ASC
    LIMIT ${USAGE_ROWS}`
  return toUsageRows(rows)
}

// ---------------------------------------------------------------- API keys

/** Every user's keys, newest first. */
export async function listAllApiKeys(): Promise<AdminApiKey[]> {
  const rows = await db.apiKey.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      prefix: true,
      createdAt: true,
      lastUsedAt: true,
      revokedAt: true,
      user: { select: { id: true, name: true, email: true } },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    owner: row.user,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }))
}

/**
 * Revoke anyone's key. The Python services cache a verified key for at most
 * a minute, so it stops working within one.
 */
export async function revokeAnyApiKey(actor: Actor, keyId: string): Promise<void> {
  const key = await db.apiKey.findUnique({
    where: { id: keyId },
    select: { name: true, prefix: true, user: { select: { email: true } } },
  })
  const result = await db.apiKey.updateMany({
    where: { id: keyId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (result.count === 0) throw notFound('Active API key')
  await recordAudit(actor, {
    action: 'api_key.revoked',
    target: `api_key:${keyId}`,
    detail: { name: key?.name, prefix: key?.prefix, owner: key?.user.email },
  })
}

// --------------------------------------------------------------- documents

/** Call the rag-service as this admin, with a freshly minted access token. */
async function asAdmin(
  adminId: string,
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = CHECK_TIMEOUT_MS, ...rest } = init
  const { token } = await mintAccessToken(adminId)
  try {
    return await fetch(`${getEnv().RAG_SERVICE_URL}${path}`, {
      ...rest,
      headers: { ...rest.headers, Authorization: `Bearer ${token}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ApiError('timeout', 'The RAG service took too long to answer')
    }
    throw new ApiError('upstream_unavailable', 'The RAG service is unreachable')
  }
}

/** Preserve known failure codes without forwarding upstream text. */
async function upstreamError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: unknown }
  } | null
  const upstreamCode = body?.error?.code
  const code = isServiceErrorCode(upstreamCode) && upstreamCode !== 'internal'
    ? upstreamCode
    : 'upstream_error'
  return new ApiError(code, serviceErrorMessage(code))
}

async function ragJson(adminId: string, path: string, init?: RequestInit & { timeoutMs?: number }) {
  const res = await asAdmin(adminId, path, init)
  if (!res.ok) throw await upstreamError(res)
  return (await res.json()) as Record<string, unknown>
}

function storeStatus(body: Record<string, unknown> | null): StoreStatus {
  if (!body) return 'unreachable'
  return body['status'] === 'connected' ? 'connected' : 'offline'
}

/**
 * With CORE_API_URL set (the lite profile), documents live in core-api's
 * shared team workspace, and the admin acts there as themselves: their own
 * access token, their role (owner) kept in step by the web app. `null` means
 * the default stack, where documents go to the rag-service.
 */
async function teamCaller(adminId: string): Promise<CoreCaller | null> {
  const baseUrl = getEnv().CORE_API_URL
  if (!baseUrl) return null
  const { authorization, workspaceId } = await backendOptions(adminId)
  if (!authorization || !workspaceId) {
    throw new ApiError('upstream_error', serviceErrorMessage('upstream_error'))
  }
  return { baseUrl, token: authorization, workspaceId }
}

/** core-api has neither an answer cache nor a way to remove documents yet. */
function notInCoreApi(what: string): ApiError {
  return new ApiError('conflict', `${what} is not available when documents are kept in core-api`)
}

export async function getDocumentStats(adminId: string): Promise<DocumentStats> {
  const caller = await teamCaller(adminId)
  if (caller) {
    const documents = await listTeamDocuments(caller).catch(() => null)
    return {
      backend: 'core',
      index: documents
        ? {
            status: 'connected',
            // What answers can draw on now: chunks of a failed document are not searched.
            chunks: readyChunks(documents),
          }
        : { status: 'unreachable', chunks: null },
      cache: null,
      documents,
    }
  }

  const [docs, cache] = await Promise.all([
    ragJson(adminId, '/documents/stats').catch(() => null),
    ragJson(adminId, '/cache/stats').catch(() => null),
  ])
  const count = (body: Record<string, unknown> | null, key: string) =>
    typeof body?.[key] === 'number' ? (body[key] as number) : null
  return {
    backend: 'rag',
    index: { status: storeStatus(docs), chunks: count(docs, 'document_count') },
    cache: { status: storeStatus(cache), answers: count(cache, 'keys') },
    documents: null,
  }
}

/** Drop every cached answer without a record: callers that already audit a bigger action use this. */
async function dropCachedAnswers(adminId: string): Promise<number> {
  const body = await ragJson(adminId, '/cache/clear', { method: 'POST' })
  return typeof body['cleared'] === 'number' ? body['cleared'] : 0
}

/** Drop every cached answer; returns how many there were. */
export async function clearAnswerCache(actor: Actor): Promise<number> {
  if (getEnv().CORE_API_URL) throw notInCoreApi('Clearing cached answers')
  const cleared = await dropCachedAnswers(actor.id)
  await recordAudit(actor, { action: 'cache.cleared', detail: { cleared } })
  return cleared
}

/**
 * Remove every document, for every user. Cached answers go too: they were
 * written from documents that no longer exist.
 */
export async function clearDocumentIndex(actor: Actor): Promise<{ cacheCleared: number | null }> {
  if (getEnv().CORE_API_URL) throw notInCoreApi('Removing documents')
  const body = await ragJson(actor.id, '/documents/clear', { method: 'POST' })
  if (body['cleared'] !== true) {
    throw new ApiError('upstream_unavailable', 'The vector store is unreachable; nothing was removed')
  }
  const cacheCleared = await dropCachedAnswers(actor.id).catch(() => null)
  await recordAudit(actor, { action: 'document.index_cleared', detail: { cacheCleared } })
  return { cacheCleared }
}

/**
 * Index one PDF, then drop cached answers so none predates it. The upload is
 * recorded as a job from start to finish, and as an audit entry either way.
 */
export async function uploadDocument(
  actor: Actor,
  file: File,
  options?: { chunker?: DocumentChunker },
): Promise<UploadResult> {
  const caller = await teamCaller(actor.id)
  if (caller) return queueInCoreApi(actor, file, caller, options)

  const safeName = sanitizeDocumentFilename(file.name)
  const job = await db.ingestionJob.create({
    data: { uploadedBy: actor.email, filename: safeName, sizeBytes: file.size, status: 'running' },
    select: { id: true },
  })
  const form = new FormData()
  form.append('file', file, safeName)
  try {
    const body = await ragJson(actor.id, '/ingest/pdf', {
      method: 'POST',
      body: form,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    })
    const chunks = typeof body['chunks'] === 'number' ? body['chunks'] : 0
    const cacheCleared = await dropCachedAnswers(actor.id).catch(() => null)
    await db.ingestionJob.update({
      where: { id: job.id },
      data: { status: 'succeeded', chunks, finishedAt: new Date() },
    })
    await recordAudit(actor, {
      action: 'document.uploaded',
      target: safeName,
      detail: { bytes: file.size, chunks },
    })
    return { filename: safeName, status: 'indexed', chunks, cacheCleared }
  } catch (error) {
    const errorCode = error instanceof ApiError ? error.code : 'internal'
    await db.ingestionJob.update({
      where: { id: job.id },
      data: { status: 'failed', error: errorCode, finishedAt: new Date() },
    })
    await recordAudit(actor, {
      action: 'document.upload_failed',
      target: safeName,
      detail: { bytes: file.size, errorCode },
    })
    throw error
  }
}

/**
 * Hand one PDF to core-api, which stores it and queues it in one transaction.
 * Indexing happens later in its ingest-worker, and core-api tracks that, so
 * no web-side job is kept: one would read "running" until it timed out.
 * core-api keeps no answer cache, so there is nothing to clear.
 */
async function queueInCoreApi(
  actor: Actor,
  file: File,
  caller: CoreCaller,
  options?: { chunker?: DocumentChunker },
): Promise<UploadResult> {
  const safeName = sanitizeDocumentFilename(file.name)
  try {
    const { document, duplicate } = options?.chunker
      ? await uploadTeamDocument(file, caller, { chunker: options.chunker })
      : await uploadTeamDocument(file, caller)
    await recordAudit(actor, {
      action: 'document.uploaded',
      target: safeName,
      detail: duplicate
        ? { bytes: file.size, documentId: document.id, duplicate: true }
        : { bytes: file.size, documentId: document.id, queued: true },
    })
    return {
      filename: safeName,
      status: duplicate ? 'duplicate' : 'queued',
      chunks: duplicate ? document.chunks : null,
      cacheCleared: null,
    }
  } catch (error) {
    const errorCode =
      error && typeof error === 'object' && 'code' in error && isServiceErrorCode(error.code)
        ? error.code
        : 'internal'
    await recordAudit(actor, {
      action: 'document.upload_failed',
      target: safeName,
      detail: { bytes: file.size, errorCode },
    })
    throw error
  }
}

/**
 * Remove one document from core-api's team workspace (the lite profile),
 * with its chunks, so answers stop drawing on it at once. The default stack's
 * rag-service has no per-document removal: there, only clearing the whole
 * index exists.
 */
export async function removeDocument(actor: Actor, documentId: string): Promise<{ title: string | null }> {
  const caller = await teamCaller(actor.id)
  if (!caller) throw new ApiError('conflict', 'Removing one document needs core-api (the lite profile)')
  const { title } = await removeTeamDocument(documentId, caller)
  await recordAudit(actor, {
    action: 'document.deleted',
    target: title ?? `document:${documentId}`,
    detail: { documentId },
  })
  return { title }
}

export async function getAdminDocumentChunks(
  adminId: string,
  documentId: string,
  params: { limit?: number; offset?: number } = {},
): Promise<DocumentChunksPageDTO> {
  const caller = await teamCaller(adminId)
  if (!caller) throw new ApiError('conflict', 'Previewing chunks needs core-api (the lite profile)')
  return listDocumentChunks(documentId, caller, params)
}

export async function openAdminDocumentEvents(
  adminId: string,
  signal?: AbortSignal,
): Promise<Response> {
  const caller = await teamCaller(adminId)
  if (!caller) throw new ApiError('conflict', 'Live document updates need core-api (the lite profile)')
  return openDocumentEventsStream(caller, signal)
}

/** A "running" job older than this outlived any possible upload: the web app restarted mid-way. */
const INTERRUPTED_AFTER_MS = UPLOAD_TIMEOUT_MS + 60_000

/** The most recent console uploads, newest first. */
export async function listIngestionJobs(limit = 20): Promise<IngestionJobDTO[]> {
  const rows = await db.ingestionJob.findMany({ orderBy: { startedAt: 'desc' }, take: limit })
  const now = Date.now()
  return rows.map((row) => ({
    id: row.id,
    filename: row.filename,
    sizeBytes: row.sizeBytes,
    status:
      row.status === 'running' && now - row.startedAt.getTime() > INTERRUPTED_AFTER_MS
        ? 'interrupted'
        : (row.status as IngestionJobDTO['status']),
    chunks: row.chunks,
    error: row.error === null ? null : serviceErrorMessage(row.error),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    uploadedBy: row.uploadedBy,
  }))
}

// ----------------------------------------------------------------- plugins

/**
 * What each Python service has installed, merged with cluster-shared overrides
 * stored in the database (authentication plugins remain locked enabled).
 */
export async function getPluginInventory(actor: Actor): Promise<PluginInventory> {
  const env = getEnv()
  // The lite profile runs core-api, not llm-service and rag-service.
  if (env.CORE_API_URL) {
    const caller = await teamCaller(actor.id).catch(() => null)
    const rows = caller ? await listCorePlugins(caller).catch(() => null) : null
    return {
      plugins: await mergePluginSettings((rows ?? []).map((row) => toPlugin('core-api', row))),
      unreachable: rows ? [] : ['core-api'],
    }
  }
  const { token } = await mintAccessToken(actor.id)
  const services = [
    { name: 'llm-service', url: env.LLM_SERVICE_URL },
    { name: 'rag-service', url: env.RAG_SERVICE_URL },
  ] as const

  const results = await Promise.all(
    services.map(async ({ name, url }) => {
      const res = await probe(`${url}/plugins`, { headers: { Authorization: `Bearer ${token}` } })
      const body = res?.ok ? ((await res.json().catch(() => null)) as unknown) : null
      if (!Array.isArray(body)) return { name, plugins: null }
      return { name, plugins: body.map((row) => toPlugin(name, row as Record<string, unknown>)) }
    }),
  )

  return {
    plugins: await mergePluginSettings(results.flatMap((result) => result.plugins ?? [])),
    unreachable: results.filter((result) => result.plugins === null).map((result) => result.name),
  }
}

function toPlugin(service: AdminPlugin['service'], row: Record<string, unknown>): AdminPlugin {
  return {
    service,
    kind: String(row['kind'] ?? ''),
    name: String(row['name'] ?? ''),
    version: String(row['version'] ?? ''),
    enabled: row['enabled'] === true,
    description: String(row['description'] ?? ''),
    permissions: Array.isArray(row['permissions']) ? row['permissions'].map(String) : [],
  }
}

// ----------------------------------------------------------- configuration

/** What this instance is configured to do, from the environment. No secrets. */
export function getConfig(): AdminConfig {
  const env = getEnv()
  return {
    publicUrl: env.AUTH_URL ?? null,
    registrationOpen: env.ALLOW_REGISTRATION,
    sovereignMode: process.env.SOVEREIGN_MODE?.trim().toLowerCase() !== 'false',
    defaultModel: env.DEFAULT_MODEL,
    identity: { issuer: env.IDENTITY_ISSUER, audience: env.IDENTITY_AUDIENCE },
    services: env.CORE_API_URL
      ? [{ name: 'core-api', url: env.CORE_API_URL }]
      : [
          { name: 'RAG', url: env.RAG_SERVICE_URL },
          { name: 'Models', url: env.LLM_SERVICE_URL },
        ],
    rateLimits: [
      { bucket: 'register', name: 'Sign-up', ...rateLimitView(RATE_LIMITS.register) },
      { bucket: 'signIn', name: 'Password sign-in', ...rateLimitView(RATE_LIMITS.signIn) },
      { bucket: 'signInFailures', name: 'Failed password sign-ins', ...rateLimitView(RATE_LIMITS.signInFailures) },
      { bucket: 'chat', name: 'Chat messages', ...rateLimitView(RATE_LIMITS.chat) },
      { bucket: 'ingest', name: 'Document uploads', ...rateLimitView(RATE_LIMITS.ingest) },
      { bucket: 'tokenExchange', name: 'Invalid API keys', ...rateLimitView(RATE_LIMITS.tokenExchange) },
    ],
    dashboardUrl: dashboardLink(env.GRAFANA_URL),
    retention: retentionPolicy(),
  }
}

/** Configuration including live runtime-overridden rate limits from the database. */
export async function getRuntimeConfig(): Promise<AdminConfig> {
  const base = getConfig()
  const rules = await getEffectiveRateLimits()
  return {
    ...base,
    rateLimits: rules.map((r) => ({
      bucket: r.bucket,
      name: r.label,
      limit: r.limit,
      windowSeconds: Math.round(r.windowMs / 1000),
      per: r.per,
    })),
  }
}

/** Persist runtime rate-limit updates and propagate to core-api when configured. */
export async function updateAdminRateLimits(
  actor: Actor,
  updates: Partial<Record<RateLimitBucket, { limit: number; windowSeconds: number }>>,
) {
  const updated = await saveRateLimitOverrides(updates)
  await recordAudit(actor, {
    action: 'rate_limit.updated',
    target: 'rate_limits',
    detail: Object.fromEntries(
      Object.entries(updates).map(([k, v]) => [k, { limit: v.limit, windowSeconds: v.windowSeconds }]),
    ),
  })

  const env = getEnv()
  if (env.CORE_API_URL && env.WEB_SERVICE_TOKEN) {
    const coreBuckets: Record<string, { limit: number; window_seconds: number }> = {}
    if (updates.chat) {
      coreBuckets.chat = { limit: updates.chat.limit, window_seconds: updates.chat.windowSeconds }
    }
    if (updates.ingest) {
      coreBuckets.ingest = { limit: updates.ingest.limit, window_seconds: updates.ingest.windowSeconds }
    }
    const authRule = updates.tokenExchange ?? updates.signIn ?? updates.register
    if (authRule) {
      coreBuckets.auth = { limit: authRule.limit, window_seconds: authRule.windowSeconds }
    }
    if (Object.keys(coreBuckets).length > 0) {
      await fetch(`${env.CORE_API_URL.replace(/\/+$/, '')}/api/v1/internal/rate-limits`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.WEB_SERVICE_TOKEN}`,
        },
        body: JSON.stringify({ buckets: coreBuckets, actor: actor.email }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined)
    }
  }

  return updated.map((r) => ({
    bucket: r.bucket,
    name: r.label,
    limit: r.limit,
    windowSeconds: Math.round(r.windowMs / 1000),
    per: r.per,
  }))
}

function rateLimitView(rule: { limit: number; windowMs: number; per: string }) {
  return { limit: rule.limit, windowSeconds: rule.windowMs / 1000, per: rule.per }
}

function dashboardLink(value: string | undefined): string | null {
  if (!value) return null
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? value : null
}
