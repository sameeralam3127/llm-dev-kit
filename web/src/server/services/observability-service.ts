import 'server-only'

import type { Prisma } from '@prisma/client'

import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { type AnswerFlag, answerFlags, type FlagOptions } from '@/lib/observability/flags'
import { percentile } from '@/lib/observability/stats'
import { parseStoredSources } from '@/lib/sources'
import { type Actor, recordAudit } from '@/server/audit'
import { notFound } from '@/server/http'
import type { FeedbackRating } from '@/types/chat'
import type {
  ObsRange,
  ObsUsage,
  RequestDetail,
  RequestFilter,
  RequestPage,
  RequestRow,
} from '@/types/observability'

/** Answers aggregated per usage request; beyond this the page says it is capped. */
export const USAGE_CAP = 50_000
export const REQUESTS_PAGE_SIZE = 50
const SCAN_BATCH = 200
const SCAN_LIMIT = 1000
const TOP_USERS = 20

const RANGE_MS: Record<ObsRange, number> = {
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000,
}

function flagOptions(): FlagOptions {
  const env = getEnv()
  return { coreApi: Boolean(env.CORE_API_URL), slowMs: env.OBS_SLOW_MS }
}

function since(range: ObsRange, now: Date): Date {
  return new Date(now.getTime() - RANGE_MS[range])
}

function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function sourceCount(stored: string | null): number {
  return parseStoredSources(stored).length
}

function tokensOf(row: { promptTokens: number | null; completionTokens: number | null }): number {
  return (row.promptTokens ?? 0) + (row.completionTokens ?? 0)
}

function rate(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole
}

function asRating(value: string | undefined): FeedbackRating | null {
  return value === 'up' || value === 'down' ? value : null
}

// ---------------------------------------------------------------- usage

export async function getUsage(range: ObsRange, now: Date = new Date()): Promise<ObsUsage> {
  const from = since(range, now)
  const rows = await db.message.findMany({
    where: { role: 'assistant', createdAt: { gte: from, lte: now } },
    orderBy: { createdAt: 'desc' },
    take: USAGE_CAP,
    select: {
      model: true,
      error: true,
      createdAt: true,
      promptTokens: true,
      completionTokens: true,
      latencyMs: true,
      firstTokenMs: true,
      chat: { select: { user: { select: { id: true, name: true, email: true } } } },
      feedback: { select: { rating: true }, take: 1 },
    },
  })

  const latencies: number[] = []
  const firstTokens: number[] = []
  const tokens = { prompt: 0, completion: 0, reported: 0 }
  const feedback = { up: 0, down: 0 }
  let errors = 0

  const days = new Map<string, { answers: number; tokens: number; latencies: number[] }>()
  for (let t = from.getTime(); utcDate(new Date(t)) <= utcDate(now); t += 24 * 3_600_000) {
    days.set(utcDate(new Date(t)), { answers: 0, tokens: 0, latencies: [] })
  }
  days.set(utcDate(now), days.get(utcDate(now)) ?? { answers: 0, tokens: 0, latencies: [] })

  const models = new Map<string, { answers: number; tokens: number; latencies: number[]; errors: number; down: number }>()
  const users = new Map<string, { userId: string; name: string | null; email: string; answers: number; tokens: number }>()

  for (const row of rows) {
    const used = tokensOf(row)
    const rating = asRating(row.feedback[0]?.rating)
    tokens.prompt += row.promptTokens ?? 0
    tokens.completion += row.completionTokens ?? 0
    if (row.promptTokens !== null || row.completionTokens !== null) tokens.reported += 1
    if (row.latencyMs !== null) latencies.push(row.latencyMs)
    if (row.firstTokenMs !== null) firstTokens.push(row.firstTokenMs)
    if (row.error !== null) errors += 1
    if (rating) feedback[rating] += 1

    const day = days.get(utcDate(row.createdAt))
    if (day) {
      day.answers += 1
      day.tokens += used
      if (row.latencyMs !== null) day.latencies.push(row.latencyMs)
    }

    const modelKey = row.model ?? 'unknown'
    const model = models.get(modelKey) ?? { answers: 0, tokens: 0, latencies: [], errors: 0, down: 0 }
    model.answers += 1
    model.tokens += used
    if (row.latencyMs !== null) model.latencies.push(row.latencyMs)
    if (row.error !== null) model.errors += 1
    if (rating === 'down') model.down += 1
    models.set(modelKey, model)

    const owner = row.chat.user
    const user = users.get(owner.id) ?? { userId: owner.id, name: owner.name, email: owner.email, answers: 0, tokens: 0 }
    user.answers += 1
    user.tokens += used
    users.set(owner.id, user)
  }

  return {
    range,
    answers: rows.length,
    capped: rows.length === USAGE_CAP,
    tokens,
    latency: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
    firstToken: { p95: percentile(firstTokens, 95) },
    errorRate: rate(errors, rows.length),
    feedback,
    days: [...days.entries()].map(([date, d]) => ({
      date,
      answers: d.answers,
      tokens: d.tokens,
      p95LatencyMs: percentile(d.latencies, 95),
    })),
    models: [...models.entries()]
      .map(([model, m]) => ({
        model,
        answers: m.answers,
        tokens: m.tokens,
        p95LatencyMs: percentile(m.latencies, 95),
        errorRate: rate(m.errors, m.answers),
        down: m.down,
      }))
      .sort((a, b) => b.answers - a.answers),
    users: [...users.values()].sort((a, b) => b.tokens - a.tokens).slice(0, TOP_USERS),
  }
}

// ---------------------------------------------------------------- requests

const requestSelect = {
  id: true,
  chatId: true,
  createdAt: true,
  model: true,
  error: true,
  truncated: true,
  sources: true,
  content: true,
  promptTokens: true,
  completionTokens: true,
  latencyMs: true,
  firstTokenMs: true,
  chat: { select: { user: { select: { id: true, name: true, email: true } } } },
  feedback: { select: { rating: true, comment: true }, take: 1 },
} satisfies Prisma.MessageSelect

type RequestRecord = Prisma.MessageGetPayload<{ select: typeof requestSelect }>

function flagsOf(row: RequestRecord, options: FlagOptions): AnswerFlag[] {
  return answerFlags(
    {
      error: row.error,
      truncated: row.truncated,
      sourceCount: sourceCount(row.sources),
      content: row.content,
      latencyMs: row.latencyMs,
    },
    options,
  )
}

function toRow(row: RequestRecord, flags: AnswerFlag[]): RequestRow {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    chatId: row.chatId,
    user: row.chat.user,
    model: row.model,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    latencyMs: row.latencyMs,
    firstTokenMs: row.firstTokenMs,
    flags,
    rating: asRating(row.feedback[0]?.rating),
  }
}

/** The part of a filter the database can apply; the rest is checked per row. */
function requestWhere(filter: RequestFilter, options: FlagOptions, now: Date): Prisma.MessageWhereInput | null {
  const where: Prisma.MessageWhereInput = {
    role: 'assistant',
    createdAt: { gte: since(filter.range, now) },
    ...(filter.model ? { model: filter.model } : {}),
    ...(filter.userId ? { chat: { userId: filter.userId } } : {}),
    ...(filter.rating ? { feedback: { some: { rating: filter.rating } } } : {}),
  }
  switch (filter.flag) {
    case 'error':
      return { ...where, error: { not: null } }
    case 'cut_off':
      return { ...where, truncated: true, error: null }
    case 'slow':
      return { ...where, latencyMs: { gt: options.slowMs } }
    case 'no_sources':
      return options.coreApi ? { ...where, sources: null, error: null, truncated: false } : null
    case 'no_citations':
      return { ...where, sources: { not: null }, error: null, truncated: false }
    default:
      return where
  }
}

function matches(filter: RequestFilter, row: RequestRecord, flags: AnswerFlag[]): boolean {
  if (filter.flag && !flags.includes(filter.flag)) return false
  if (filter.review && !(flags.length > 0 || row.feedback[0]?.rating === 'down')) return false
  return true
}

/**
 * Newest answers first, at most one page. Filters that need the answer text
 * (missing citations, the review queue) are applied in batches; a page then
 * stops after SCAN_LIMIT rows, and `nextCursor` continues from there.
 */
export async function listRequests(filter: RequestFilter, now: Date = new Date()): Promise<RequestPage> {
  const options = flagOptions()
  const where = requestWhere(filter, options, now)
  if (!where) return { rows: [], nextCursor: null }

  const rows: RequestRow[] = []
  let cursor = filter.cursor
  let scanned = 0

  while (rows.length < REQUESTS_PAGE_SIZE && scanned < SCAN_LIMIT) {
    const batch = await db.message.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: SCAN_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: requestSelect,
    })
    for (const record of batch) {
      scanned += 1
      cursor = record.id
      const flags = flagsOf(record, options)
      if (matches(filter, record, flags)) rows.push(toRow(record, flags))
      if (rows.length === REQUESTS_PAGE_SIZE) {
        return { rows, nextCursor: await hasMore(where, record.id) ? record.id : null }
      }
    }
    if (batch.length < SCAN_BATCH) return { rows, nextCursor: null }
  }
  return { rows, nextCursor: cursor ?? null }
}

async function hasMore(where: Prisma.MessageWhereInput, after: string): Promise<boolean> {
  const next = await db.message.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    cursor: { id: after },
    skip: 1,
    select: { id: true },
  })
  return next.length > 0
}

// ---------------------------------------------------------------- detail

/** One answer with its question. Reading message text is audited. */
export async function getRequest(actor: Actor, id: string): Promise<RequestDetail> {
  const record = await db.message.findFirst({ where: { id, role: 'assistant' }, select: { ...requestSelect, position: true } })
  if (!record) throw notFound('Answer')

  const question = await db.message.findFirst({
    where: { chatId: record.chatId, role: 'user', position: { lt: record.position } },
    orderBy: { position: 'desc' },
    select: { content: true },
  })

  await recordAudit(actor, { action: 'observability.message_viewed', target: `message:${id}` })

  return {
    ...toRow(record, flagsOf(record, flagOptions())),
    question: question?.content ?? null,
    answer: record.content,
    sources: parseStoredSources(record.sources),
    comment: record.feedback[0]?.comment ?? null,
  }
}
