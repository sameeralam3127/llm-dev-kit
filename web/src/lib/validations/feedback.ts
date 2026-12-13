import { z } from 'zod'

export const FEEDBACK_COMMENT_MAX_CHARS = 1000

export const feedbackSchema = z.object({
  rating: z.enum(['up', 'down']),
  comment: z.string().trim().max(FEEDBACK_COMMENT_MAX_CHARS).optional(),
})

export type FeedbackInput = z.infer<typeof feedbackSchema>
