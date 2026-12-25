import { RATE_LIMITS, rateLimit } from '@/server/rate-limit'
import { getEffectiveRateLimit } from '@/server/services/rate-limit-service'

/**
 * Failed exchanges allowed per caller address. Only failures count: the
 * Python services all reach this route from one address, so a limit on
 * attempts would let anyone sending made-up keys lock out every real key.
 * Lookups are a SHA-256 and an indexed read, cheap enough to do first. The
 * numbers live in RATE_LIMITS, which the admin console shows.
 */
export const TOKEN_EXCHANGE_FAILURES = RATE_LIMITS.tokenExchange

export type ApiKeyCheck =
  | { ok: true; userId: string }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'rate_limited'; retryAfterSeconds: number }

/** Resolve `key`, charging `source`'s failure limit only when it is invalid. */
export async function checkApiKey(
  key: string,
  source: string,
  resolve: (key: string) => Promise<string | null>,
): Promise<ApiKeyCheck> {
  const userId = key ? await resolve(key) : null
  if (userId) return { ok: true, userId }

  const { limit, windowMs } = await getEffectiveRateLimit('tokenExchange')
  const failures = rateLimit(`token-exchange-failures:${source}`, limit, windowMs)
  if (!failures.ok) {
    return { ok: false, reason: 'rate_limited', retryAfterSeconds: failures.retryAfterSeconds }
  }
  return { ok: false, reason: 'invalid' }
}
