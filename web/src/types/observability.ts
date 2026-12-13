import type { AnswerFlag } from '@/lib/observability/flags'
import type { FeedbackRating, MessageSource } from '@/types/chat'

export type ObsRange = '24h' | '7d' | '30d'

export interface ObsUsage {
  range: ObsRange
  answers: number
  /** True when the range held more answers than were aggregated (the most recent 50,000). */
  capped: boolean
  /** `reported` counts answers whose backend reported either token count. */
  tokens: { prompt: number; completion: number; reported: number }
  latency: { p50: number | null; p95: number | null }
  firstToken: { p95: number | null }
  errorRate: number | null
  feedback: { up: number; down: number }
  days: { date: string; answers: number; tokens: number; p95LatencyMs: number | null }[]
  models: {
    model: string
    answers: number
    tokens: number
    p95LatencyMs: number | null
    errorRate: number | null
    down: number
  }[]
  users: { userId: string; name: string | null; email: string; answers: number; tokens: number }[]
}

export interface RequestRow {
  id: string
  createdAt: string
  chatId: string
  user: { id: string; name: string | null; email: string }
  model: string | null
  promptTokens: number | null
  completionTokens: number | null
  latencyMs: number | null
  firstTokenMs: number | null
  flags: AnswerFlag[]
  rating: FeedbackRating | null
}

export interface RequestPage {
  rows: RequestRow[]
  nextCursor: string | null
}

export interface RequestDetail extends RequestRow {
  question: string | null
  answer: string
  sources: MessageSource[]
  comment: string | null
}

export interface RequestFilter {
  range: ObsRange
  model?: string
  userId?: string
  flag?: AnswerFlag
  rating?: FeedbackRating
  /** Rated down, or carrying any flag. */
  review?: boolean
  cursor?: string
}
