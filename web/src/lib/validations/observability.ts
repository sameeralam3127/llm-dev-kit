import { z } from 'zod'

import { ANSWER_FLAGS, type AnswerFlag } from '@/lib/observability/flags'

export const obsRangeSchema = z.enum(['24h', '7d', '30d']).default('7d')

/** Prisma cuids: the only ids these routes accept. */
export const obsIdSchema = z.string().regex(/^[a-z0-9]{10,40}$/)

export const usageQuerySchema = z.object({ range: obsRangeSchema })

export const requestsQuerySchema = z
  .object({
    range: obsRangeSchema,
    model: z.string().min(1).max(200).optional(),
    userId: obsIdSchema.optional(),
    flag: z.enum(ANSWER_FLAGS as [AnswerFlag, ...AnswerFlag[]]).optional(),
    rating: z.enum(['up', 'down']).optional(),
    review: z.enum(['1', 'true']).optional(),
    cursor: obsIdSchema.optional(),
  })
  .transform(({ review, ...rest }) => ({ ...rest, ...(review ? { review: true } : {}) }))
