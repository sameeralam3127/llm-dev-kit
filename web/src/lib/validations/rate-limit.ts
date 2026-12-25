import { z } from 'zod'

import type { RateLimitKey } from '@/types/admin'

export const RATE_LIMIT_KEYS = [
  'register',
  'chat',
  'tokenExchange',
  'signIn',
  'signInFailures',
] as const satisfies readonly RateLimitKey[]

export const RATE_LIMIT_BOUNDS = {
  limit: { min: 1, max: 10_000 },
  windowSeconds: { min: 10, max: 86_400 },
} as const

export const rateLimitKeySchema = z.enum(RATE_LIMIT_KEYS)

export const updateRateLimitSchema = z.strictObject({
  key: rateLimitKeySchema,
  limit: z
    .number()
    .int('Limit must be a whole number')
    .min(RATE_LIMIT_BOUNDS.limit.min, `Limit must be at least ${RATE_LIMIT_BOUNDS.limit.min}`)
    .max(RATE_LIMIT_BOUNDS.limit.max, `Limit must be at most ${RATE_LIMIT_BOUNDS.limit.max}`),
  windowSeconds: z
    .number()
    .int('Window must be a whole number of seconds')
    .min(
      RATE_LIMIT_BOUNDS.windowSeconds.min,
      `Window must be at least ${RATE_LIMIT_BOUNDS.windowSeconds.min} seconds`,
    )
    .max(
      RATE_LIMIT_BOUNDS.windowSeconds.max,
      `Window must be at most ${RATE_LIMIT_BOUNDS.windowSeconds.max} seconds`,
    ),
})

export const resetRateLimitSchema = z.strictObject({
  key: rateLimitKeySchema,
  reset: z.literal(true),
})

export const rateLimitPatchSchema = z.union([resetRateLimitSchema, updateRateLimitSchema])

export type UpdateRateLimitInput = z.infer<typeof updateRateLimitSchema>
export type ResetRateLimitInput = z.infer<typeof resetRateLimitSchema>
export type RateLimitPatchInput = z.infer<typeof rateLimitPatchSchema>
