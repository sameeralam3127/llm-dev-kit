import 'server-only'

import { db } from '@/lib/db'
import { runRedisCommands } from '@/server/redis'

export type RateLimitBucket =
  | 'register'
  | 'signIn'
  | 'signInFailures'
  | 'chat'
  | 'ingest'
  | 'tokenExchange'

export interface RateLimitRuleDefinition {
  bucket: RateLimitBucket
  label: string
  limit: number
  windowMs: number
  per: string
}

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * Built-in defaults (overridable via env or runtime Admin configuration).
 */
export const RATE_LIMITS = {
  register: {
    limit: envPositiveInt('RATE_LIMIT_AUTH_LIMIT', 5),
    windowMs: envPositiveInt('RATE_LIMIT_AUTH_WINDOW_SECONDS', 3600) * 1000,
    per: 'IP address',
  },
  chat: {
    limit: envPositiveInt('RATE_LIMIT_CHAT_LIMIT', 60),
    windowMs: envPositiveInt('RATE_LIMIT_CHAT_WINDOW_SECONDS', 60) * 1000,
    per: 'user and IP address',
  },
  ingest: {
    limit: envPositiveInt('RATE_LIMIT_INGEST_LIMIT', 20),
    windowMs: envPositiveInt('RATE_LIMIT_INGEST_WINDOW_SECONDS', 3600) * 1000,
    per: 'user and IP address',
  },
  tokenExchange: {
    limit: envPositiveInt('RATE_LIMIT_AUTH_LIMIT', 60),
    windowMs: envPositiveInt('RATE_LIMIT_AUTH_WINDOW_SECONDS', 60) * 1000,
    per: 'caller address, invalid keys only',
  },
  signIn: {
    limit: envPositiveInt('RATE_LIMIT_AUTH_LIMIT', 10),
    windowMs: envPositiveInt('RATE_LIMIT_AUTH_WINDOW_SECONDS', 60) * 1000,
    per: 'IP address',
  },
  signInFailures: {
    limit: 5,
    windowMs: 15 * 60_000,
    per: 'email, failed attempts only',
  },
} as const

export const RATE_LIMIT_LABELS: Record<RateLimitBucket, string> = {
  register: 'Sign-up',
  signIn: 'Password sign-in',
  signInFailures: 'Failed password sign-ins',
  chat: 'Chat messages',
  ingest: 'Document uploads',
  tokenExchange: 'Invalid API keys',
}

export const RATE_LIMIT_BUCKETS: readonly RateLimitBucket[] = [
  'register',
  'signIn',
  'signInFailures',
  'chat',
  'ingest',
  'tokenExchange',
]

// Matches services/plugins/ratelimit_redis/src/ldk_plugin_ratelimit_redis/limiter.py.
const TOKEN_BUCKET_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000.0
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil or ts == nil then
    tokens = capacity
    ts = now
else
    local elapsed = math.max(0, now - ts)
    tokens = math.min(capacity, tokens + elapsed * rate)
    ts = now
end
local allowed = 0
local retry_after = 0
if tokens >= cost then
    tokens = tokens - cost
    allowed = 1
else
    retry_after = (cost - tokens) / rate
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(ts))
local ttl = math.max(1, math.ceil(capacity / rate) + 60)
redis.call('EXPIRE', KEYS[1], ttl)
return {allowed, math.floor(tokens), tostring(retry_after)}
`

const REDIS_PREFIX = 'ldk:rl:'

interface MemoryBucketState {
  tokens: number
  updatedAtMs: number
  ttlMs: number
}

const memoryBuckets = new Map<string, MemoryBucketState>()
let lastSweep = 0

function sweepMemoryBuckets(now: number): void {
  if (now - lastSweep <= 60_000) return
  for (const [key, state] of memoryBuckets) {
    if (now - state.updatedAtMs > state.ttlMs) memoryBuckets.delete(key)
  }
  lastSweep = now
}

function memoryRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { ok: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now()
  sweepMemoryBuckets(now)

  const ratePerMs = limit / Math.max(1, windowMs)
  const ttlMs = Math.max(60_000, windowMs + 60_000)
  const existing = memoryBuckets.get(key)
  let tokens = existing
    ? Math.min(limit, existing.tokens + Math.max(0, now - existing.updatedAtMs) * ratePerMs)
    : limit

  if (tokens >= 1) {
    tokens -= 1
    memoryBuckets.set(key, { tokens, updatedAtMs: now, ttlMs })
    return { ok: true, remaining: Math.floor(tokens), retryAfterSeconds: 0 }
  }

  memoryBuckets.set(key, { tokens, updatedAtMs: now, ttlMs })
  const retryAfterMs = (1 - tokens) / ratePerMs
  return {
    ok: false,
    remaining: 0,
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
  }
}

function redisUrl(): string | undefined {
  const raw = process.env.REDIS_URL?.trim()
  return raw || undefined
}

/**
 * Shared token-bucket rate limit backed by Redis when `REDIS_URL` is set,
 * falling back cleanly to the in-process token bucket when Redis is absent or
 * unreachable.
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: boolean; remaining: number; retryAfterSeconds: number }> {
  const url = redisUrl()
  if (url) {
    const ratePerSecond = limit / Math.max(0.001, windowMs / 1000)
    try {
      const [reply] = await runRedisCommands(url, [
        ['EVAL', TOKEN_BUCKET_LUA, 1, `${REDIS_PREFIX}${key}`, limit, ratePerSecond, 1],
      ])
      if (Array.isArray(reply) && reply.length >= 3) {
        const ok = Number(reply[0]) === 1
        const remaining = ok ? Math.max(0, Number(reply[1]) || 0) : 0
        const retryAfter = ok ? 0 : Math.max(1, Math.ceil(Number(reply[2]) || 1))
        return { ok, remaining, retryAfterSeconds: retryAfter }
      }
    } catch {
      // Fall back to in-process token bucket rather than failing requests.
    }
  }
  return memoryRateLimit(key, limit, windowMs)
}

/**
 * Whether `key` currently has less than 1 token available, without spending one.
 */
export async function isLimited(key: string, limit: number, windowMs = 15 * 60_000): Promise<boolean> {
  const url = redisUrl()
  if (url) {
    try {
      const replies = await runRedisCommands(url, [
        ['HMGET', `${REDIS_PREFIX}${key}`, 'tokens', 'ts'],
        ['TIME'],
      ])
      const state = replies[0]
      const timeArr = replies[1]
      if (Array.isArray(state) && Array.isArray(timeArr) && state[0] !== null && state[1] !== null) {
        const nowSec = Number(timeArr[0]) + Number(timeArr[1]) / 1_000_000
        const ratePerSec = limit / Math.max(0.001, windowMs / 1000)
        const tokens = Math.min(limit, Number(state[0]) + Math.max(0, nowSec - Number(state[1])) * ratePerSec)
        return tokens < 1
      }
      if (Array.isArray(state) && state[0] === null) return false
    } catch {
      // Fall through to memory bucket check.
    }
  }
  const bucket = memoryBuckets.get(key)
  if (!bucket) return false
  const ratePerMs = limit / Math.max(1, windowMs)
  const tokens = Math.min(limit, bucket.tokens + Math.max(0, Date.now() - bucket.updatedAtMs) * ratePerMs)
  return tokens < 1
}

/** Forget `key`'s bucket, for example after a successful sign-in. */
export async function clearLimit(key: string): Promise<void> {
  memoryBuckets.delete(key)
  const url = redisUrl()
  if (url) {
    try {
      await runRedisCommands(url, [['DEL', `${REDIS_PREFIX}${key}`]])
    } catch {
      // Best-effort clear on Redis.
    }
  }
}

// ------------------------------------------------ runtime-configurable rules

const CACHE_TTL_MS = 5_000
let cachedOverrides: Map<RateLimitBucket, { limit: number; windowMs: number }> | null = null
let cachedAt = 0

export function invalidateRateLimitConfigCache(): void {
  cachedOverrides = null
  cachedAt = 0
}

async function loadOverrides(): Promise<Map<RateLimitBucket, { limit: number; windowMs: number }>> {
  const now = Date.now()
  if (cachedOverrides && now - cachedAt < CACHE_TTL_MS) return cachedOverrides

  const next = new Map<RateLimitBucket, { limit: number; windowMs: number }>()
  const client = (db as { rateLimitConfig?: { findMany?: () => Promise<Array<{ bucket: string; limit: number; windowSeconds: number }>> } })
    ?.rateLimitConfig
  if (
    client &&
    typeof client.findMany === 'function' &&
    (process.env.NODE_ENV !== 'test' ||
      Boolean(process.env.LDK_TEST_RATE_LIMIT_DB) ||
      'mock' in client.findMany)
  ) {
    try {
      const rows = await client.findMany()
      for (const row of rows) {
        if ((RATE_LIMIT_BUCKETS as readonly string[]).includes(row.bucket)) {
          next.set(row.bucket as RateLimitBucket, {
            limit: row.limit,
            windowMs: row.windowSeconds * 1000,
          })
        }
      }
    } catch {
      // Keep built-in defaults if DB is unreachable or uninitialized in a test.
    }
  }
  cachedOverrides = next
  cachedAt = now
  return next
}

export async function getRule(bucket: RateLimitBucket): Promise<RateLimitRuleDefinition> {
  const defaults = RATE_LIMITS[bucket]
  const overrides = await loadOverrides()
  const override = overrides.get(bucket)
  return {
    bucket,
    label: RATE_LIMIT_LABELS[bucket],
    limit: override?.limit ?? defaults.limit,
    windowMs: override?.windowMs ?? defaults.windowMs,
    per: defaults.per,
  }
}

export async function getEffectiveRateLimits(): Promise<RateLimitRuleDefinition[]> {
  const overrides = await loadOverrides()
  return RATE_LIMIT_BUCKETS.map((bucket) => {
    const defaults = RATE_LIMITS[bucket]
    const override = overrides.get(bucket)
    return {
      bucket,
      label: RATE_LIMIT_LABELS[bucket],
      limit: override?.limit ?? defaults.limit,
      windowMs: override?.windowMs ?? defaults.windowMs,
      per: defaults.per,
    }
  })
}

export async function saveRateLimitOverrides(
  updates: Partial<Record<RateLimitBucket, { limit: number; windowSeconds: number }>>,
): Promise<RateLimitRuleDefinition[]> {
  for (const bucket of RATE_LIMIT_BUCKETS) {
    const spec = updates[bucket]
    if (!spec) continue
    await db.rateLimitConfig.upsert({
      where: { bucket },
      create: { bucket, limit: spec.limit, windowSeconds: spec.windowSeconds },
      update: { limit: spec.limit, windowSeconds: spec.windowSeconds },
    })
  }
  invalidateRateLimitConfigCache()
  return getEffectiveRateLimits()
}

/** Enforce a runtime-configured bucket across one or more identity keys (e.g. user + IP). */
export async function enforceRateLimit(
  bucket: RateLimitBucket,
  keys: readonly string[],
): Promise<{ ok: boolean; remaining: number; retryAfterSeconds: number }> {
  const rule = await getRule(bucket)
  let minRemaining = rule.limit
  for (const key of keys) {
    const decision = await rateLimit(`${bucket}:${key}`, rule.limit, rule.windowMs)
    if (!decision.ok) return decision
    if (decision.remaining < minRemaining) minRemaining = decision.remaining
  }
  return { ok: true, remaining: minRemaining, retryAfterSeconds: 0 }
}

/** Extract the trusted client IP from proxy headers. */
export function clientIp(request: Request): string {
  // X-Real-IP is set by the gateway from $remote_addr, which a client cannot
  // override. X-Forwarded-For's first entry is client-chosen: the gateway
  // appends the real address, so trusting the first entry would let a client
  // get a fresh rate-limit bucket on every request by rotating the header.
  const real = request.headers.get('x-real-ip')?.trim()
  if (real) return real
  const forwarded = request.headers.get('x-forwarded-for')
  return (
    forwarded?.split(',').map((entry) => entry.trim()).filter(Boolean).pop() ||
    'unknown'
  )
}

/** Best-effort client identity for anonymous endpoints. */
export function clientKey(request: Request, scope: string): string {
  return `${scope}:${clientIp(request)}`
}
