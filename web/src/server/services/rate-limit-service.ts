import 'server-only'

import { db } from '@/lib/db'
import { type Actor, recordAudit } from '@/server/audit'
import { RATE_LIMIT_LABELS, RATE_LIMITS } from '@/server/rate-limit'
import type { RateLimitKey, RateLimitRuleDTO } from '@/types/admin'

const CACHE_TTL_MS = 30_000
const FALLBACK_CACHE_TTL_MS = 5_000

const RATE_LIMIT_ORDER: readonly RateLimitKey[] = [
  'register',
  'signIn',
  'signInFailures',
  'chat',
  'tokenExchange',
]

interface CachedOverride {
  limit: number
  windowSeconds: number
}

let cachedOverrides: { values: Map<RateLimitKey, CachedOverride>; expiresAt: number } | null = null
let inflightLoad: Promise<Map<RateLimitKey, CachedOverride>> | null = null
let loadGeneration = 0

function isRateLimitKey(value: string): value is RateLimitKey {
  return value in RATE_LIMITS
}

function toRuleDTO(
  key: RateLimitKey,
  row?: { limit: number; windowSeconds: number; updatedAt: Date },
): RateLimitRuleDTO {
  const fallback = RATE_LIMITS[key]
  const defaultWindowSeconds = Math.round(fallback.windowMs / 1000)
  return {
    key,
    name: RATE_LIMIT_LABELS[key],
    limit: row?.limit ?? fallback.limit,
    windowSeconds: row?.windowSeconds ?? defaultWindowSeconds,
    per: fallback.per,
    defaultLimit: fallback.limit,
    defaultWindowSeconds,
    overridden: Boolean(row),
    updatedAt: row ? row.updatedAt.toISOString() : null,
  }
}

async function loadOverrides(): Promise<Map<RateLimitKey, CachedOverride>> {
  const now = Date.now()
  if (cachedOverrides && now < cachedOverrides.expiresAt) {
    return cachedOverrides.values
  }

  if (inflightLoad) return inflightLoad

  if (typeof db?.rateLimitSetting?.findMany !== 'function') {
    return new Map<RateLimitKey, CachedOverride>()
  }

  const generation = loadGeneration
  const load = (async () => {
    const values = new Map<RateLimitKey, CachedOverride>()
    try {
      const rows = await db.rateLimitSetting.findMany({
        select: { key: true, limit: true, windowSeconds: true },
      })
      for (const row of rows) {
        if (isRateLimitKey(row.key)) {
          values.set(row.key, { limit: row.limit, windowSeconds: row.windowSeconds })
        }
      }
      if (loadGeneration === generation) {
        cachedOverrides = { values, expiresAt: Date.now() + CACHE_TTL_MS }
      }
    } catch {
      // Gracefully fall back to built-in defaults during startup or tests when
      // the database or table is not yet available.
      if (loadGeneration === generation) {
        cachedOverrides = { values, expiresAt: Date.now() + FALLBACK_CACHE_TTL_MS }
      }
    } finally {
      if (loadGeneration === generation) inflightLoad = null
    }
    return values
  })()

  inflightLoad = load
  return load
}

/** Forget cached rate-limit overrides so the next check reloads from the database. */
export function invalidateRateLimitCache(): void {
  loadGeneration += 1
  cachedOverrides = null
  inflightLoad = null
}

/** Every rate limit rule, merging persisted admin overrides over built-in defaults. */
export async function listRateLimits(): Promise<RateLimitRuleDTO[]> {
  const rows = await db.rateLimitSetting.findMany()
  const byKey = new Map<RateLimitKey, (typeof rows)[number]>()
  for (const row of rows) {
    if (isRateLimitKey(row.key)) {
      byKey.set(row.key, row)
    }
  }
  return RATE_LIMIT_ORDER.map((key) => toRuleDTO(key, byKey.get(key)))
}

/**
 * Effective limit and window for runtime enforcement. Reads through a short
 * in-memory cache and falls back to built-in defaults if the DB query fails.
 */
export async function getEffectiveRateLimit(
  key: RateLimitKey,
): Promise<{ limit: number; windowMs: number; per: string }> {
  const fallback = RATE_LIMITS[key]
  const overrides = await loadOverrides()
  const override = overrides.get(key)
  if (!override) {
    return { limit: fallback.limit, windowMs: fallback.windowMs, per: fallback.per }
  }
  return {
    limit: override.limit,
    windowMs: override.windowSeconds * 1000,
    per: fallback.per,
  }
}

/** Persist an override for one rate limit rule and record an audit event atomically. */
export async function updateRateLimit(
  actor: Actor,
  input: { key: RateLimitKey; limit: number; windowSeconds: number },
): Promise<RateLimitRuleDTO> {
  const fallback = RATE_LIMITS[input.key]
  const defaultWindowSeconds = Math.round(fallback.windowMs / 1000)

  const row = await db.$transaction(async (tx) => {
    const previous = await tx.rateLimitSetting.findUnique({
      where: { key: input.key },
      select: { limit: true, windowSeconds: true },
    })
    const saved = await tx.rateLimitSetting.upsert({
      where: { key: input.key },
      create: {
        key: input.key,
        limit: input.limit,
        windowSeconds: input.windowSeconds,
      },
      update: {
        limit: input.limit,
        windowSeconds: input.windowSeconds,
      },
    })
    await recordAudit(
      actor,
      {
        action: 'rate_limit.updated',
        target: `rate_limit:${input.key}`,
        detail: {
          name: RATE_LIMIT_LABELS[input.key],
          limit: input.limit,
          windowSeconds: input.windowSeconds,
          previousLimit: previous?.limit ?? fallback.limit,
          previousWindowSeconds: previous?.windowSeconds ?? defaultWindowSeconds,
        },
      },
      tx,
    )
    return saved
  })

  invalidateRateLimitCache()
  return toRuleDTO(input.key, row)
}

/** Remove any override for one rate limit rule, returning it to its built-in default. */
export async function resetRateLimit(
  actor: Actor,
  key: RateLimitKey,
): Promise<RateLimitRuleDTO> {
  const fallback = RATE_LIMITS[key]
  const defaultWindowSeconds = Math.round(fallback.windowMs / 1000)

  await db.$transaction(async (tx) => {
    const previous = await tx.rateLimitSetting.findUnique({
      where: { key },
      select: { limit: true, windowSeconds: true },
    })
    if (previous) {
      await tx.rateLimitSetting.deleteMany({ where: { key } })
    }
    await recordAudit(
      actor,
      {
        action: 'rate_limit.reset',
        target: `rate_limit:${key}`,
        detail: {
          name: RATE_LIMIT_LABELS[key],
          limit: fallback.limit,
          windowSeconds: defaultWindowSeconds,
          ...(previous
            ? {
                previousLimit: previous.limit,
                previousWindowSeconds: previous.windowSeconds,
              }
            : {}),
        },
      },
      tx,
    )
  })

  invalidateRateLimitCache()
  return toRuleDTO(key)
}
