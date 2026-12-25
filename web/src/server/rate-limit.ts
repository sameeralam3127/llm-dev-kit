import 'server-only'

import type { RateLimitKey } from '@/types/admin'

interface Bucket {
  count: number
  resetAt: number
}

/**
 * Every limit the app enforces, in one place: the routes read them from here
 * (with optional admin overrides via rate-limit-service.ts) and the admin
 * console shows them, so the two cannot drift apart.
 */
export const RATE_LIMITS = {
  register: { limit: 5, windowMs: 60 * 60 * 1000, per: 'IP address' },
  chat: { limit: 60, windowMs: 60_000, per: 'user' },
  tokenExchange: { limit: 60, windowMs: 60_000, per: 'caller address, invalid keys only' },
  signIn: { limit: 10, windowMs: 60_000, per: 'IP address' },
  signInFailures: { limit: 5, windowMs: 15 * 60_000, per: 'email, failed attempts only' },
} as const

export const RATE_LIMIT_LABELS: Record<RateLimitKey, string> = {
  register: 'Sign-up',
  signIn: 'Password sign-in',
  signInFailures: 'Failed password sign-ins',
  chat: 'Chat messages',
  tokenExchange: 'Invalid API keys',
}

const buckets = new Map<string, Bucket>()
let lastSweep = 0

/**
 * Fixed-window limiter held in process memory.
 *
 * Deliberately simple: it exists to blunt credential stuffing and runaway
 * clients on a single-instance deployment. Behind more than one replica this
 * becomes per-replica — swap in Redis (the compose stack already runs one)
 * before relying on it as a hard quota.
 */
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { ok: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now()

  // Amortised cleanup so abandoned keys cannot grow the map without bound.
  if (now - lastSweep > 60_000) {
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(bucketKey)
    }
    lastSweep = now
  }

  const existing = buckets.get(key)
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { ok: true, remaining: limit - 1, retryAfterSeconds: 0 }
  }

  existing.count += 1
  const ok = existing.count <= limit

  return {
    ok,
    remaining: Math.max(0, limit - existing.count),
    retryAfterSeconds: ok ? 0 : Math.ceil((existing.resetAt - now) / 1000),
  }
}

/**
 * Whether `key` has already used `limit` in its current window, without
 * counting this check. For limits that count only failures: check first,
 * call `rateLimit` once the attempt has failed.
 */
export function isLimited(key: string, limit: number): boolean {
  const bucket = buckets.get(key)
  return Boolean(bucket && bucket.resetAt > Date.now() && bucket.count >= limit)
}

/** Forget `key`'s window, for example after a successful sign-in. */
export function clearLimit(key: string): void {
  buckets.delete(key)
}

/** Best-effort client identity for anonymous endpoints. */
export function clientKey(request: Request, scope: string): string {
  // X-Real-IP is set by the gateway from $remote_addr, which a client cannot
  // override. X-Forwarded-For's first entry is client-chosen: the gateway
  // appends the real address, so trusting the first entry would let a client
  // get a fresh rate-limit bucket on every request by rotating the header.
  const real = request.headers.get('x-real-ip')?.trim()
  if (real) return `${scope}:${real}`
  // Without X-Real-IP, use the last X-Forwarded-For entry: the one the
  // nearest trusted proxy appended.
  const forwarded = request.headers.get('x-forwarded-for')
  const ip =
    forwarded?.split(',').map((entry) => entry.trim()).filter(Boolean).pop() ||
    'unknown'
  return `${scope}:${ip}`
}